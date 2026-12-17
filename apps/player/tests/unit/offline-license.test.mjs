import test from "node:test";
import assert from "node:assert/strict";
import { readOfflineLicense } from "../../src/offline-license.ts";

const now = 1_800_000_000_000;
const expiresAt = now + 3600_000;
const deviceId = "fixture-A";
const token = (claims = {}) => [
  Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
  Buffer.from(JSON.stringify({ deviceId, type: "OFFLINE_LICENSE", exp: expiresAt / 1000, ...claims })).toString("base64url"),
  "syntheticSignature",
].join(".");
const record = (fields = {}) => JSON.stringify({ token: token(), expiresAt, ...fields });

test("legacy envelope is accepted only for the matching JWT device", () => {
  assert.deepEqual(readOfflineLicense(record(), deviceId, now), { token: token(), deviceId, expiresAt });
  assert.equal(readOfflineLicense(record(), "fixture-B", now), null);
});

test("explicit envelope device must also match", () => {
  assert.equal(readOfflineLicense(record({ deviceId: "fixture-B" }), deviceId, now), null);
  assert.equal(readOfflineLicense(record({ deviceId }), deviceId, now)?.expiresAt, expiresAt);
});

test("token claim must match even if envelope matches", () => {
  assert.equal(readOfflineLicense(record({ deviceId, token: token({ deviceId: "fixture-B" }) }), deviceId, now), null);
});

test("grace tokens are not offline playback licenses", () => {
  assert.equal(readOfflineLicense(record({ token: token({ type: "KILLSWITCH_GRACE" }) }), deviceId, now), null);
});

test("expiry is bounded by both envelope and token claim", () => {
  assert.equal(readOfflineLicense(record({ expiresAt: expiresAt + 1000 }), deviceId, now)?.expiresAt, expiresAt);
  assert.equal(readOfflineLicense(record({ expiresAt: expiresAt - 1000 }), deviceId, now)?.expiresAt, expiresAt - 1000);
});

test("expired or exactly expired metadata is rejected", () => {
  assert.equal(readOfflineLicense(record({ expiresAt: now }), deviceId, now), null);
  assert.equal(readOfflineLicense(record({ token: token({ exp: now / 1000 }) }), deviceId, now), null);
});

test("malformed, missing, unsafe, or nonnumeric input fails closed", () => {
  for (const raw of [null, "{", "null", "[]", "{}", record({ token: "invalid" }), record({ token: "a.b." }), record({ expiresAt: "1800003600000" }), record({ token: token({ exp: 1e30 }) }), record({ token: token({ exp: "1800003600" }) }), "x".repeat(32769)]) {
    assert.equal(readOfflineLicense(raw, deviceId, now), null);
  }
});

test("unicode device identities decode consistently", () => {
  const id = "táxi-ñ";
  assert.equal(readOfflineLicense(record({ token: token({ deviceId: id }) }), id, now)?.deviceId, id);
});
