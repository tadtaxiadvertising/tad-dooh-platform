import { createHash, createPublicKey, verify } from "node:crypto";

type BoundChallenge = Readonly<{
  deviceRowId: string;
  authSubject: string;
  driverId: string;
  nonce: string;
  keyFingerprint: string;
  issuedAtMs: number;
  expiresAtMs: number;
}>;

export type DevicePossessionChallenge = BoundChallenge &
  Readonly<{ challengeId: string; generation: string }>;

export type DeviceFirstKeyChallenge = BoundChallenge &
  Readonly<{ approvalId: string }>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hex = /^[0-9a-f]{64}$/;
const maxLifetimeMs = 5 * 60 * 1000;

function canonicalBytes(value: unknown, length: number): Buffer | null {
  if (typeof value !== "string" || value.length > length * 2) return null;
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== length || bytes.toString("base64url") !== value) {
    return null;
  }
  return bytes;
}

function isUuid(value: unknown): boolean {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

/** Unwired candidate. The challenge and expected key come from server state. */
export function possessionChallengeBytes(
  challenge: DevicePossessionChallenge,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      "TAD-DEVICE-POSSESSION-V1",
      challenge.challengeId,
      challenge.deviceRowId,
      challenge.authSubject,
      challenge.driverId,
      challenge.generation,
      challenge.nonce,
      challenge.keyFingerprint,
      challenge.issuedAtMs,
      challenge.expiresAtMs,
    ]),
    "utf8",
  );
}

/**
 * Verify control of an already authorized P-256 key, not physical hardware
 * attestation or approval. Consume the nonce atomically in a separate writer.
 * Never accept an expected key fingerprint supplied by an unauthenticated
 * caller, nor authorize an initial association solely from this proof.
 */
export function verifyDevicePossession(
  challenge: DevicePossessionChallenge,
  authorizedFingerprint: string,
  publicKeySpki: string,
  signature: string,
  nowMs: number,
): boolean {
  try {
    if (
      !isUuid(challenge.challengeId) ||
      typeof challenge.generation !== "string" ||
      !/^[1-9][0-9]{0,18}$/.test(challenge.generation) ||
      BigInt(challenge.generation) > 9223372036854775807n ||
      BigInt(challenge.generation).toString() !== challenge.generation
    ) {
      return false;
    }
    return verifyBoundSignature(
      challenge,
      authorizedFingerprint,
      publicKeySpki,
      signature,
      nowMs,
      possessionChallengeBytes(challenge),
    );
  } catch {
    return false;
  }
}

/** First enrollment is not a rotation and has no existing generation. */
export function firstKeyChallengeBytes(
  challenge: DeviceFirstKeyChallenge,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      "TAD-DEVICE-FIRST-KEY-V1",
      challenge.approvalId,
      challenge.deviceRowId,
      challenge.authSubject,
      challenge.driverId,
      challenge.nonce,
      challenge.keyFingerprint,
      challenge.issuedAtMs,
      challenge.expiresAtMs,
    ]),
    "utf8",
  );
}

/**
 * Unwired first-key proof. The expected fingerprint and immutable approval
 * must originate in an independently authorized enrollment ceremony.
 * Verification alone cannot authorize the first-key database mutation.
 */
export function verifyDeviceFirstKey(
  challenge: DeviceFirstKeyChallenge,
  authorizedFingerprint: string,
  publicKeySpki: string,
  signature: string,
  nowMs: number,
): boolean {
  try {
    if (!isUuid(challenge.approvalId)) return false;
    return verifyBoundSignature(
      challenge,
      authorizedFingerprint,
      publicKeySpki,
      signature,
      nowMs,
      firstKeyChallengeBytes(challenge),
    );
  } catch {
    return false;
  }
}

function verifyBoundSignature(
  challenge: BoundChallenge,
  authorizedFingerprint: string,
  publicKeySpki: string,
  signature: string,
  nowMs: number,
  signedBytes: Buffer,
): boolean {
  try {
    if (
      !isUuid(challenge.deviceRowId) ||
      !isUuid(challenge.authSubject) ||
      typeof challenge.driverId !== "string" ||
      challenge.driverId.length === 0 ||
      challenge.driverId.length > 128 ||
      challenge.driverId.trim() !== challenge.driverId ||
      !canonicalBytes(challenge.nonce, 32) ||
      typeof authorizedFingerprint !== "string" ||
      !hex.test(authorizedFingerprint) ||
      challenge.keyFingerprint !== authorizedFingerprint ||
      !Number.isSafeInteger(nowMs) ||
      !Number.isSafeInteger(challenge.issuedAtMs) ||
      !Number.isSafeInteger(challenge.expiresAtMs) ||
      challenge.issuedAtMs < 0 ||
      challenge.issuedAtMs > nowMs ||
      challenge.expiresAtMs <= nowMs ||
      challenge.expiresAtMs - challenge.issuedAtMs > maxLifetimeMs
    ) {
      return false;
    }

    // Canonical uncompressed P-256 SPKI is exactly 91 DER bytes.
    const der = canonicalBytes(publicKeySpki, 91);
    const proof = canonicalBytes(signature, 64);
    if (!der || !proof) return false;
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    if (
      key.asymmetricKeyType !== "ec" ||
      key.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
      !key.export({ format: "der", type: "spki" }).equals(der) ||
      createHash("sha256").update(der).digest("hex") !== authorizedFingerprint
    ) {
      return false;
    }

    return verify(
      "sha256",
      signedBytes,
      { key, dsaEncoding: "ieee-p1363" },
      proof,
    );
  } catch {
    return false;
  }
}
