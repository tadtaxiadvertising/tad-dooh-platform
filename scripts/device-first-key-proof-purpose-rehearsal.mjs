// Isolated real crypto regression; no environment credentials or database.
import assert from "node:assert/strict";
import { createHash, randomBytes, webcrypto } from "node:crypto";
import {
  firstKeyChallengeBytes,
  possessionChallengeBytes,
  verifyDeviceFirstKey,
  verifyDevicePossession,
} from "../apps/api/src/modules/device/device-possession-proof.candidate.ts";

const now = 1_800_000_000_000;
const pair = await webcrypto.subtle.generateKey(
  {name:"ECDSA",namedCurve:"P-256"}, false, ["sign","verify"],
);
const der = Buffer.from(await webcrypto.subtle.exportKey("spki",pair.publicKey));
const fingerprint = createHash("sha256").update(der).digest("hex");
const spki = der.toString("base64url");
const id = "00000000-0000-4000-8000-000000000001";
const common = {
  deviceRowId:"00000000-0000-4000-8000-000000000002",
  authSubject:"00000000-0000-4000-8000-000000000003",
  driverId:"fixture-driver",
  nonce:randomBytes(32).toString("base64url"),
  keyFingerprint:fingerprint,
  issuedAtMs:now-1000,
  expiresAtMs:now+60_000,
};
const first = {...common,approvalId:id};
const rotation = {...common,challengeId:id,generation:"1"};
async function sign(bytes) {
  return Buffer.from(await webcrypto.subtle.sign(
    {name:"ECDSA",hash:"SHA-256"},pair.privateKey,Uint8Array.from(bytes),
  )).toString("base64url");
}
const firstProof = await sign(firstKeyChallengeBytes(first));
const rotationProof = await sign(possessionChallengeBytes(rotation));
// Exact previous rotation wire encoding must survive the refactor.
assert.equal(possessionChallengeBytes(rotation).toString("utf8"),JSON.stringify([
  "TAD-DEVICE-POSSESSION-V1",id,common.deviceRowId,common.authSubject,
  common.driverId,"1",common.nonce,fingerprint,common.issuedAtMs,common.expiresAtMs,
]));
assert.equal(verifyDeviceFirstKey(first,fingerprint,spki,firstProof,now),true);
assert.equal(verifyDevicePossession(rotation,fingerprint,spki,rotationProof,now),true);
assert.equal(verifyDeviceFirstKey(first,fingerprint,spki,rotationProof,now),false);
assert.equal(verifyDevicePossession(rotation,fingerprint,spki,firstProof,now),false);
for(const patch of [
  {approvalId:"00000000-0000-4000-8000-000000000004"},
  {deviceRowId:"00000000-0000-4000-8000-000000000004"},
  {authSubject:"00000000-0000-4000-8000-000000000004"},
  {driverId:"other-driver"},
  {nonce:randomBytes(32).toString("base64url")},
  {expiresAtMs:now+30_000},
]) {
  assert.equal(verifyDeviceFirstKey({...first,...patch},fingerprint,spki,firstProof,now),false);
}
assert.equal(verifyDeviceFirstKey(first,"0".repeat(64),spki,firstProof,now),false);
assert.equal(verifyDeviceFirstKey(first,fingerprint,spki,firstProof,first.expiresAtMs),false);
// The signature itself is valid for the altered transcript, but the
// generation representation is not canonical. The regex end anchor alone
// can permit a final newline; bigint round-trip must reject it.
const malformed = {...rotation,generation:"1\n"};
const malformedProof = await sign(possessionChallengeBytes(malformed));
assert.equal(verifyDevicePossession(malformed,fingerprint,spki,malformedProof,now),false);
console.log("TAD_DEVICE_FIRST_KEY_PURPOSE_SEPARATION_PASS");
