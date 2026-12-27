// Unwired enrollment candidate. Never call creation on ordinary reconnect.
const dbName = "tad_device_identity_candidate_v1";
const storeName = "identity";
const slot = "device-key";

type StoredKey = { id: string; pair: CryptoKeyPair };
export type DeviceKeyHandle = Readonly<{
  fingerprint: string;
  publicKeySpki: ArrayBuffer;
  privateKey: CryptoKey;
}>;

function openIdentity(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, { keyPath: "id" });
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("IDENTITY_STORAGE_BLOCKED"));
    };
    request.onerror = () => reject(new Error("IDENTITY_STORAGE_OPEN_FAILED"));
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

async function inspect(pair: CryptoKeyPair): Promise<DeviceKeyHandle> {
  const { privateKey, publicKey } = pair;
  if (
    privateKey.type !== "private" ||
    privateKey.extractable ||
    privateKey.algorithm.name !== "ECDSA" ||
    (privateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" ||
    privateKey.usages.length !== 1 ||
    privateKey.usages[0] !== "sign" ||
    publicKey.type !== "public" ||
    publicKey.algorithm.name !== "ECDSA" ||
    (publicKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256" ||
    publicKey.usages.length !== 1 ||
    publicKey.usages[0] !== "verify"
  ) {
    throw new Error("IDENTITY_KEY_INVALID");
  }
  const publicKeySpki = await crypto.subtle.exportKey("spki", publicKey);
  const digest = await crypto.subtle.digest("SHA-256", publicKeySpki);
  const fingerprint = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  // Detect a mismatched stored pair, not just a matching public fingerprint.
  const probe = crypto.getRandomValues(new Uint8Array(32));
  const algorithm = { name: "ECDSA", hash: "SHA-256" };
  const signature = await crypto.subtle.sign(algorithm, privateKey, probe);
  if (!(await crypto.subtle.verify(algorithm, publicKey, signature, probe))) {
    throw new Error("IDENTITY_KEY_PAIR_MISMATCH");
  }
  return { fingerprint, publicKeySpki, privateKey };
}

/** Read only. Missing, inaccessible or mismatched identity never regenerates. */
export async function loadDeviceKey(
  expectedFingerprint: string,
): Promise<DeviceKeyHandle | null> {
  if (!/^[0-9a-f]{64}$/.test(expectedFingerprint)) {
    throw new Error("IDENTITY_EXPECTED_FINGERPRINT_INVALID");
  }
  const db = await openIdentity();
  try {
    const stored = await new Promise<StoredKey | undefined>(
      (resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).get(slot);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
        tx.onerror = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
      },
    );
    if (stored === undefined) return null;
    const handle = await inspect(stored.pair);
    if (handle.fingerprint !== expectedFingerprint) {
      throw new Error("IDENTITY_FINGERPRINT_MISMATCH");
    }
    return handle;
  } finally {
    db.close();
  }
}

/**
 * Explicit first-key preparation only, not authorization or recovery.
 * Caller must establish an independently approved enrollment ceremony.
 * add(), not put(), prevents concurrent or repeated silent replacement.
 */
export async function prepareFirstDeviceKey(): Promise<DeviceKeyHandle> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const handle = await inspect(pair);
  const db = await openIdentity();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).add({ id: slot, pair });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("IDENTITY_STORAGE_WRITE_FAILED"));
      tx.onerror = () => reject(new Error("IDENTITY_STORAGE_WRITE_FAILED"));
    });
    return handle;
  } finally {
    db.close();
  }
}

// Staging is not activation. The request ID is allocated by the trusted
// rotation ceremony, before approving the new public fingerprint.
export type RotationKeyScope = Readonly<{
  requestId: string;
  deviceRowId: string;
  generation: string;
}>;

type RotationStoredKey = StoredKey & { scope: RotationKeyScope };
type PublicDeviceKey = Pick<DeviceKeyHandle, "fingerprint" | "publicKeySpki">;

function rotationSlot(scope: RotationKeyScope): string {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (
    typeof scope.requestId !== "string" ||
    scope.requestId.length !== 36 ||
    !uuid.test(scope.requestId) ||
    typeof scope.deviceRowId !== "string" ||
    scope.deviceRowId.length !== 36 ||
    !uuid.test(scope.deviceRowId) ||
    typeof scope.generation !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(scope.generation) ||
    BigInt(scope.generation) >= 9223372036854775807n
  ) {
    throw new Error("IDENTITY_ROTATION_SCOPE_INVALID");
  }
  return "rotation:" + scope.requestId;
}

function publicDescriptor(handle: DeviceKeyHandle): PublicDeviceKey {
  return {
    fingerprint: handle.fingerprint,
    publicKeySpki: handle.publicKeySpki,
  };
}

async function readRotationHandle(
  scope: RotationKeyScope,
): Promise<DeviceKeyHandle | null> {
  const bound = { ...scope };
  const id = rotationSlot(bound);
  const db = await openIdentity();
  try {
    const stored = await new Promise<RotationStoredKey | undefined>(
      (resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx.objectStore(storeName).get(id);
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
        tx.onerror = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
      },
    );
    if (stored === undefined) return null;
    if (
      stored.id !== id ||
      stored.scope?.requestId !== bound.requestId ||
      stored.scope?.deviceRowId !== bound.deviceRowId ||
      stored.scope?.generation !== bound.generation
    ) {
      throw new Error("IDENTITY_ROTATION_SCOPE_MISMATCH");
    }
    return await inspect(stored.pair);
  } finally {
    db.close();
  }
}

/** Recover the staged public descriptor without creating or activating a key. */
export async function readPreparedRotationKey(
  scope: RotationKeyScope,
): Promise<PublicDeviceKey | null> {
  const handle = await readRotationHandle(scope);
  return handle ? publicDescriptor(handle) : null;
}

/** Only explicit preparation; no overwrite on duplicate request or retry. */
export async function prepareRotationDeviceKey(
  scope: RotationKeyScope,
): Promise<PublicDeviceKey> {
  const bound = { ...scope };
  const id = rotationSlot(bound);
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const handle = await inspect(pair);
  const db = await openIdentity();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).add({ id, scope: bound, pair });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error("IDENTITY_STORAGE_WRITE_FAILED"));
      tx.onerror = () => reject(new Error("IDENTITY_STORAGE_WRITE_FAILED"));
    });
    return publicDescriptor(handle);
  } finally {
    db.close();
  }
}

/** Load only an explicitly selected request and independently approved key. */
export async function loadRotationDeviceKey(
  scope: RotationKeyScope,
  expectedFingerprint: string,
): Promise<DeviceKeyHandle | null> {
  if (
    typeof expectedFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(expectedFingerprint)
  ) {
    throw new Error("IDENTITY_EXPECTED_FINGERPRINT_INVALID");
  }
  const handle = await readRotationHandle(scope);
  if (handle && handle.fingerprint !== expectedFingerprint) {
    throw new Error("IDENTITY_FINGERPRINT_MISMATCH");
  }
  return handle;
}

// Fixture-only local history. Neither a stored pointer nor a matching
// envelope authenticates a server, actor, device or live signing session.
export type ExpectedRotationConfirmation = Readonly<{
  requestId: string;
  deviceRowId: string;
  ownerId: string;
  sourceGeneration: string;
  sourceFingerprint: string;
  fingerprint: string;
}>;

type ConfirmedRotation = ExpectedRotationConfirmation &
  Readonly<{ generation: string }>;

type ConfirmationRecord = ConfirmedRotation & { id: string };

function confirmationMatches(
  record: ConfirmedRotation | undefined,
  expected: ConfirmedRotation,
): boolean {
  return (
    record !== undefined &&
    record.requestId === expected.requestId &&
    record.deviceRowId === expected.deviceRowId &&
    record.ownerId === expected.ownerId &&
    record.sourceGeneration === expected.sourceGeneration &&
    record.sourceFingerprint === expected.sourceFingerprint &&
    record.generation === expected.generation &&
    record.fingerprint === expected.fingerprint
  );
}

/**
 * Unwired fixture: expected must come from independently authorized state.
 * The caller must authenticate a current committed server response separately.
 * Bootstrap is deliberately limited to the original generation-one key.
 */
export async function recordRotationConfirmationCandidate(
  expected: ExpectedRotationConfirmation,
  response: unknown,
): Promise<"RECORDED" | "REPLAY"> {
  const bound = {
    requestId: expected.requestId,
    deviceRowId: expected.deviceRowId,
    ownerId: expected.ownerId,
    sourceGeneration: expected.sourceGeneration,
    sourceFingerprint: expected.sourceFingerprint,
    fingerprint: expected.fingerprint,
  };
  const scope = {
    requestId: bound.requestId,
    deviceRowId: bound.deviceRowId,
    generation: bound.sourceGeneration,
  };
  const stagedId = rotationSlot(scope);
  const fingerprintPattern = /^[0-9a-f]{64}$/;
  if (
    typeof bound.ownerId !== "string" ||
    bound.ownerId.length < 1 ||
    bound.ownerId.length > 256 ||
    typeof bound.sourceFingerprint !== "string" ||
    !fingerprintPattern.test(bound.sourceFingerprint) ||
    typeof bound.fingerprint !== "string" ||
    !fingerprintPattern.test(bound.fingerprint) ||
    bound.sourceFingerprint === bound.fingerprint
  ) {
    throw new Error("IDENTITY_CONFIRMATION_EXPECTED_INVALID");
  }
  const generation = (BigInt(bound.sourceGeneration) + 1n).toString();
  const binding: ConfirmedRotation = { ...bound, generation };
  if (typeof response !== "object" || response === null) {
    throw new Error("IDENTITY_CONFIRMATION_INVALID");
  }
  const value = response as Record<string, unknown>;
  if (
    Object.keys(value).length !== 8 ||
    value.version !== "TAD-ROTATION-CONFIRMATION-V1" ||
    (value.outcome !== "COMMITTED_NEW" &&
      value.outcome !== "COMMITTED_REPLAY") ||
    value.requestId !== bound.requestId ||
    value.deviceRowId !== bound.deviceRowId ||
    value.ownerId !== bound.ownerId ||
    value.sourceGeneration !== bound.sourceGeneration ||
    value.generation !== generation ||
    value.fingerprint !== bound.fingerprint
  ) {
    throw new Error("IDENTITY_CONFIRMATION_INVALID");
  }
  if (!(await loadRotationDeviceKey(scope, bound.fingerprint))) {
    throw new Error("IDENTITY_CONFIRMATION_KEY_MISSING");
  }
  if (
    bound.sourceGeneration === "1" &&
    !(await loadDeviceKey(bound.sourceFingerprint))
  ) {
    throw new Error("IDENTITY_CONFIRMATION_KEY_MISSING");
  }
  const receiptId = "confirmed:" + bound.requestId;
  const pointerId = "confirmed-current:" + bound.deviceRowId;
  const db = await openIdentity();
  try {
    return await new Promise<"RECORDED" | "REPLAY">((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      let result: "RECORDED" | "REPLAY" = "RECORDED";
      let failure = "IDENTITY_CONFIRMATION_WRITE_FAILED";
      function deny(code: string) {
        failure = code;
        tx.abort();
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error(failure));
      const staged = store.get(stagedId);
      const receipt = store.get(receiptId);
      const pointer = store.get(pointerId);
      const initial = store.get(slot);
      initial.onsuccess = () => {
        // All earlier reads in this transaction have completed. Supported
        // writers are add-only for key records; arbitrary storage tampering
        // is not an authenticated operation or a supported writer.
        const key = staged.result as RotationStoredKey | undefined;
        const saved = receipt.result as ConfirmationRecord | undefined;
        const current = pointer.result as ConfirmationRecord | undefined;
        if (
          !key ||
          key.scope?.requestId !== scope.requestId ||
          key.scope?.deviceRowId !== scope.deviceRowId ||
          key.scope?.generation !== scope.generation ||
          (bound.sourceGeneration === "1" && !initial.result)
        ) {
          deny("IDENTITY_CONFIRMATION_KEY_MISSING");
          return;
        }
        if (saved) {
          if (
            confirmationMatches(saved, binding) &&
            confirmationMatches(current, binding)
          ) {
            result = "REPLAY";
            return;
          }
          deny("IDENTITY_CONFIRMATION_CONFLICT");
          return;
        }
        if (
          current
            ? current.deviceRowId !== bound.deviceRowId ||
              current.ownerId !== bound.ownerId ||
              current.generation !== bound.sourceGeneration ||
              current.fingerprint !== bound.sourceFingerprint
            : bound.sourceGeneration !== "1"
        ) {
          deny("IDENTITY_CONFIRMATION_CONFLICT");
          return;
        }
        store.add({ ...binding, id: receiptId });
        store.put({ ...binding, id: pointerId });
      };
    });
  } finally {
    db.close();
  }
}

export type ExpectedDeviceRecovery = Readonly<{
  recoveryId: string;
  requestId: string;
  deviceRowId: string;
  ownerId: string;
  previousGeneration: string;
  previousFingerprint: string;
  sourceGeneration: string;
  fingerprint: string;
}>;

type RecoveryBinding = ExpectedDeviceRecovery &
  Readonly<{ generation: string }>;
type RecoveryRecord = RecoveryBinding & {
  id: string;
  previousKeyScope: RotationKeyScope | null;
};
type IdentityPointer = ConfirmationRecord | RecoveryRecord;

function recoveryMatches(
  record: IdentityPointer | undefined,
  expected: RecoveryBinding,
): record is RecoveryRecord {
  return (
    record !== undefined &&
    "recoveryId" in record &&
    record.recoveryId === expected.recoveryId &&
    record.requestId === expected.requestId &&
    record.deviceRowId === expected.deviceRowId &&
    record.ownerId === expected.ownerId &&
    record.previousGeneration === expected.previousGeneration &&
    record.previousFingerprint === expected.previousFingerprint &&
    record.sourceGeneration === expected.sourceGeneration &&
    record.generation === expected.generation &&
    record.fingerprint === expected.fingerprint
  );
}

function sameRotationScope(
  left: RotationKeyScope | null,
  right: RotationKeyScope | null,
): boolean {
  return left === null || right === null
    ? left === right
    : left.requestId === right.requestId &&
        left.deviceRowId === right.deviceRowId &&
        left.generation === right.generation;
}

function previousScope(
  current: IdentityPointer | undefined,
  binding: RecoveryBinding,
): RotationKeyScope | null {
  if (current === undefined && binding.previousGeneration === "1") {
    return null;
  }
  if (
    !current ||
    current.deviceRowId !== binding.deviceRowId ||
    current.ownerId !== binding.ownerId ||
    current.generation !== binding.previousGeneration ||
    current.fingerprint !== binding.previousFingerprint
  ) {
    throw new Error("IDENTITY_RECOVERY_CONFLICT");
  }
  return {
    requestId: current.requestId,
    deviceRowId: current.deviceRowId,
    generation: current.sourceGeneration,
  };
}

/**
 * Unwired recovery rehearsal. The caller must obtain independent trusted
 * expected state and a committed authenticated recovery response. Shape
 * matching cannot establish authority. No runtime use or queue changes.
 */
export async function recordDeviceRecoveryCandidate(
  expected: ExpectedDeviceRecovery,
  response: unknown,
): Promise<"RECORDED" | "REPLAY"> {
  const bound = {
    recoveryId: expected.recoveryId,
    requestId: expected.requestId,
    deviceRowId: expected.deviceRowId,
    ownerId: expected.ownerId,
    previousGeneration: expected.previousGeneration,
    previousFingerprint: expected.previousFingerprint,
    sourceGeneration: expected.sourceGeneration,
    fingerprint: expected.fingerprint,
  };
  const scope = {
    requestId: bound.requestId,
    deviceRowId: bound.deviceRowId,
    generation: bound.sourceGeneration,
  };
  const stagedId = rotationSlot(scope);
  rotationSlot({ ...scope, requestId: bound.recoveryId });
  const fingerprintPattern = /^[0-9a-f]{64}$/;
  if (
    typeof bound.ownerId !== "string" ||
    bound.ownerId.length < 1 ||
    bound.ownerId.length > 256 ||
    typeof bound.previousGeneration !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(bound.previousGeneration) ||
    BigInt(bound.previousGeneration) >= BigInt(bound.sourceGeneration) ||
    BigInt(bound.sourceGeneration) - BigInt(bound.previousGeneration) > 32n ||
    typeof bound.previousFingerprint !== "string" ||
    !fingerprintPattern.test(bound.previousFingerprint) ||
    typeof bound.fingerprint !== "string" ||
    !fingerprintPattern.test(bound.fingerprint) ||
    bound.previousFingerprint === bound.fingerprint
  ) {
    throw new Error("IDENTITY_RECOVERY_EXPECTED_INVALID");
  }
  const generation = (BigInt(bound.sourceGeneration) + 1n).toString();
  const binding: RecoveryBinding = { ...bound, generation };
  if (typeof response !== "object" || response === null) {
    throw new Error("IDENTITY_RECOVERY_INVALID");
  }
  const value = response as Record<string, unknown>;
  const envelope = {
    ...binding,
    version: "TAD-DEVICE-RECOVERY-V1",
    outcome: "COMMITTED_REPLAY",
  };
  if (
    Object.keys(value).length !== Object.keys(envelope).length ||
    Object.entries(envelope).some(
      ([key, expectedValue]) =>
        !Object.prototype.hasOwnProperty.call(value, key) ||
        value[key] !== expectedValue,
    )
  ) {
    throw new Error("IDENTITY_RECOVERY_INVALID");
  }
  const receiptId = "recovered:" + bound.recoveryId;
  const pointerId = "confirmed-current:" + bound.deviceRowId;
  const ordinaryId = "confirmed:" + bound.requestId;
  const db = await openIdentity();
  try {
    // Snapshot the prior pointer and any recovery receipt before WebCrypto.
    // Crypto cannot be awaited inside an idle IndexedDB write transaction.
    const snapshot = await new Promise<{
      saved: RecoveryRecord | undefined;
      current: IdentityPointer | undefined;
    }>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const saved = store.get(receiptId);
      const current = store.get(pointerId);
      tx.oncomplete = () =>
        resolve({ saved: saved.result, current: current.result });
      tx.onabort = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
    });
    let prior: RotationKeyScope | null;
    if (snapshot.saved) {
      if (
        !recoveryMatches(snapshot.saved, binding) ||
        !recoveryMatches(snapshot.current, binding)
      ) {
        throw new Error("IDENTITY_RECOVERY_CONFLICT");
      }
      prior = snapshot.saved.previousKeyScope;
    } else {
      prior = previousScope(snapshot.current, binding);
    }
    if (
      prior === null
        ? bound.previousGeneration !== "1"
        : prior.deviceRowId !== bound.deviceRowId ||
          (BigInt(prior.generation) + 1n).toString() !==
            bound.previousGeneration
    ) {
      throw new Error("IDENTITY_RECOVERY_CONFLICT");
    }
    const oldKey = prior
      ? await loadRotationDeviceKey(prior, bound.previousFingerprint)
      : await loadDeviceKey(bound.previousFingerprint);
    if (!oldKey || !(await loadRotationDeviceKey(scope, bound.fingerprint))) {
      throw new Error("IDENTITY_RECOVERY_KEY_MISSING");
    }
    const priorId = prior ? rotationSlot(prior) : slot;
    return await new Promise<"RECORDED" | "REPLAY">((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      let result: "RECORDED" | "REPLAY" = "RECORDED";
      let failure = "IDENTITY_RECOVERY_WRITE_FAILED";
      function deny(code: string) {
        failure = code;
        tx.abort();
      }
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(new Error(failure));
      const staged = store.get(stagedId);
      const previous = store.get(priorId);
      const receipt = store.get(receiptId);
      const ordinary = store.get(ordinaryId);
      const pointer = store.get(pointerId);
      pointer.onsuccess = () => {
        const newKey = staged.result as RotationStoredKey | undefined;
        const old = previous.result as RotationStoredKey | undefined;
        const saved = receipt.result as RecoveryRecord | undefined;
        const current = pointer.result as IdentityPointer | undefined;
        // Supported key writers are add-only. Recheck presence and scope;
        // arbitrary privileged IndexedDB tampering is outside this fixture.
        if (
          !newKey ||
          newKey.id !== stagedId ||
          !newKey.scope ||
          !sameRotationScope(newKey.scope, scope) ||
          !old ||
          old.id !== priorId ||
          (prior !== null &&
            (!old.scope || !sameRotationScope(old.scope, prior)))
        ) {
          deny("IDENTITY_RECOVERY_KEY_MISSING");
          return;
        }
        if (ordinary.result !== undefined) {
          deny("IDENTITY_RECOVERY_CONFLICT");
          return;
        }
        if (saved) {
          if (
            recoveryMatches(saved, binding) &&
            recoveryMatches(current, binding) &&
            sameRotationScope(saved.previousKeyScope, prior) &&
            sameRotationScope(current.previousKeyScope, prior)
          ) {
            result = "REPLAY";
            return;
          }
          deny("IDENTITY_RECOVERY_CONFLICT");
          return;
        }
        try {
          if (!sameRotationScope(previousScope(current, binding), prior)) {
            deny("IDENTITY_RECOVERY_CONFLICT");
            return;
          }
        } catch {
          deny("IDENTITY_RECOVERY_CONFLICT");
          return;
        }
        const record = { ...binding, previousKeyScope: prior };
        store.add({ ...record, id: receiptId });
        store.put({ ...record, id: pointerId });
      };
    });
  } finally {
    db.close();
  }
}

export type ExpectedConfirmedKey = Readonly<{
  requestId: string;
  deviceRowId: string;
  ownerId: string;
  sourceGeneration: string;
  fingerprint: string;
  recoveryId?: string;
}>;

/**
 * Unwired signing-key selection. Expected binding must be independently
 * authenticated and current on the server. Local evidence alone grants no
 * authority. The receiver must still fence current authority at admission.
 */
export async function loadConfirmedRotationDeviceKey(
  expected: ExpectedConfirmedKey,
): Promise<DeviceKeyHandle> {
  const bound = {
    requestId: expected.requestId,
    deviceRowId: expected.deviceRowId,
    ownerId: expected.ownerId,
    sourceGeneration: expected.sourceGeneration,
    fingerprint: expected.fingerprint,
    recoveryId: expected.recoveryId,
  };
  const scope = {
    requestId: bound.requestId,
    deviceRowId: bound.deviceRowId,
    generation: bound.sourceGeneration,
  };
  rotationSlot(scope);
  if (bound.recoveryId !== undefined) {
    rotationSlot({ ...scope, requestId: bound.recoveryId });
  }
  if (
    typeof bound.ownerId !== "string" ||
    bound.ownerId.length < 1 ||
    bound.ownerId.length > 256
  ) {
    throw new Error("IDENTITY_CONFIRMED_KEY_INVALID");
  }
  const generation = (BigInt(bound.sourceGeneration) + 1n).toString();
  const key = await loadRotationDeviceKey(scope, bound.fingerprint);
  if (!key) throw new Error("POP_SIGNED_IDENTITY_MISSING");
  const db = await openIdentity();
  try {
    const pointerId = "confirmed-current:" + bound.deviceRowId;
    const receiptId =
      bound.recoveryId === undefined
        ? "confirmed:" + bound.requestId
        : "recovered:" + bound.recoveryId;
    const records = await new Promise<{
      current: IdentityPointer | undefined;
      saved: IdentityPointer | undefined;
    }>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const current = store.get(pointerId);
      const saved = store.get(receiptId);
      tx.oncomplete = () =>
        resolve({ current: current.result, saved: saved.result });
      tx.onabort = () => reject(new Error("IDENTITY_STORAGE_READ_FAILED"));
    });
    const { current, saved } = records;
    if (
      !current ||
      !saved ||
      current.id !== pointerId ||
      saved.id !== receiptId ||
      current.requestId !== bound.requestId ||
      current.deviceRowId !== bound.deviceRowId ||
      current.ownerId !== bound.ownerId ||
      current.sourceGeneration !== bound.sourceGeneration ||
      current.generation !== generation ||
      current.fingerprint !== bound.fingerprint
    ) {
      throw new Error("IDENTITY_CONFIRMED_KEY_CONFLICT");
    }
    if (bound.recoveryId === undefined) {
      if (
        "recoveryId" in current ||
        "recoveryId" in saved ||
        !confirmationMatches(saved, current)
      ) {
        throw new Error("IDENTITY_CONFIRMED_KEY_CONFLICT");
      }
    } else if (
      !("recoveryId" in current) ||
      current.recoveryId !== bound.recoveryId ||
      !recoveryMatches(saved, current) ||
      !sameRotationScope(saved.previousKeyScope, current.previousKeyScope)
    ) {
      throw new Error("IDENTITY_CONFIRMED_KEY_CONFLICT");
    }
    return key;
  } finally {
    db.close();
  }
}
