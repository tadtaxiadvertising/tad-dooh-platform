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
