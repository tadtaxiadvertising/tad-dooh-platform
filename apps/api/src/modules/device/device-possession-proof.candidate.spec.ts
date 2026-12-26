import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  webcrypto,
} from "node:crypto";
import {
  possessionChallengeBytes,
  verifyDevicePossession,
  type DevicePossessionChallenge,
} from "./device-possession-proof.candidate";

const now = 1_800_000_000_000;
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const der = key.publicKey.export({ type: "spki", format: "der" });
const fingerprint = createHash("sha256").update(der).digest("hex");
const challenge: DevicePossessionChallenge = {
  challengeId: "00000000-0000-4000-8000-000000000001",
  deviceRowId: "00000000-0000-4000-8000-000000000002",
  authSubject: "00000000-0000-4000-8000-000000000003",
  driverId: "fixture-driver",
  generation: "42",
  nonce: randomBytes(32).toString("base64url"),
  keyFingerprint: fingerprint,
  issuedAtMs: now - 1000,
  expiresAtMs: now + 60_000,
};
const signature = sign("sha256", possessionChallengeBytes(challenge), {
  key: key.privateKey,
  dsaEncoding: "ieee-p1363",
}).toString("base64url");

function check(
  value = challenge,
  expected = fingerprint,
  spki = der.toString("base64url"),
  proof = signature,
  time = now,
) {
  return verifyDevicePossession(value, expected, spki, proof, time);
}

describe("unwired device possession proof candidate", () => {
  it("accepts a P-256 signature for the exact authorized challenge", () => {
    expect(check()).toBe(true);
  });

  it("interoperates with Web Crypto P-256 and a non-extractable private key", async () => {
    const pair = await webcrypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const publicDer = Buffer.from(
      await webcrypto.subtle.exportKey("spki", pair.publicKey),
    );
    const expected = createHash("sha256").update(publicDer).digest("hex");
    const bound = { ...challenge, keyFingerprint: expected };
    const proof = Buffer.from(
      await webcrypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        pair.privateKey,
        Uint8Array.from(possessionChallengeBytes(bound)),
      ),
    );
    expect(pair.privateKey.extractable).toBe(false);
    const spki = publicDer.toString("base64url");
    const encoded = proof.toString("base64url");
    expect(check(bound, expected, spki, encoded)).toBe(true);
  });

  it.each([
    { challengeId: "00000000-0000-4000-8000-000000000004" },
    { deviceRowId: "00000000-0000-4000-8000-000000000004" },
    { authSubject: "00000000-0000-4000-8000-000000000004" },
    { driverId: "other-driver" },
    { generation: "43" },
    { nonce: randomBytes(32).toString("base64url") },
    { expiresAtMs: now + 30_000 },
  ])("rejects a proof replayed against altered bindings (%s)", (patch) => {
    expect(check({ ...challenge, ...patch })).toBe(false);
  });

  it("rejects a different key even with a valid signature", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const otherDer = other.publicKey.export({ format: "der", type: "spki" });
    const proof = sign("sha256", possessionChallengeBytes(challenge), {
      key: other.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const otherSpki = otherDer.toString("base64url");
    expect(check(challenge, fingerprint, otherSpki, proof)).toBe(false);
  });

  it("rejects malformed encodings and unapproved fingerprints", () => {
    expect(check(challenge, "0".repeat(64))).toBe(false);
    const paddedKey = der.toString("base64url") + "=";
    expect(check(challenge, fingerprint, paddedKey)).toBe(false);
    expect(check(challenge, fingerprint, undefined, "bad")).toBe(false);
    expect(check({ ...challenge, nonce: "bad" })).toBe(false);
    expect(check({ ...challenge, generation: "042" })).toBe(false);
  });

  it("rejects expired, future-issued and oversized challenges", () => {
    const expiry = challenge.expiresAtMs;
    const accepted = check(
      challenge,
      fingerprint,
      undefined,
      signature,
      expiry,
    );
    expect(accepted).toBe(false);
    expect(check({ ...challenge, issuedAtMs: now + 1 })).toBe(false);
    expect(check({ ...challenge, expiresAtMs: now + 600_000 })).toBe(false);
  });

  it("rejects a DER-encoded signature instead of the fixed P1363 format", () => {
    const bytes = possessionChallengeBytes(challenge);
    const proof = sign("sha256", bytes, key.privateKey);
    const encoded = proof.toString("base64url");
    expect(check(challenge, fingerprint, undefined, encoded)).toBe(false);
  });
});
