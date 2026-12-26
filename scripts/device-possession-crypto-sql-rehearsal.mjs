// Disposable integration fixture. Never connect to a production database.
import assert from "node:assert/strict";
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  possessionChallengeBytes,
  verifyDevicePossession,
} from "../apps/api/src/modules/device/device-possession-proof.candidate.ts";

const container = process.argv[2];
assert.match(container ?? "", /^tad-device-authority-[0-9]+-[0-9]+$/);
function sql(statement, values = {}) {
  const args = [
    "exec", "-i", container, "psql", "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres",
    "-d", "tad_device_credential_fixture",
  ];
  for (const [name, value] of Object.entries(values)) {
    assert.match(name, /^[a-z_]+$/);
    args.push("-v", name + "=" + String(value));
  }
  return execFileSync("docker", [...args, "-f", "-"], {
    input: statement,
    encoding: "utf8",
    timeout: 20_000,
  }).trim();
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
assert.equal(sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text;"), "tad_device_credential_fixture:true");
const device = "00000000-0000-4000-8000-000000000001";
const actor = "30000000-0000-4000-8000-000000000004";
const entity = "20000000-0000-4000-8000-000000000004";
const request = "40000000-0000-4000-8000-000000000006";
const challengeId = "50000000-0000-4000-8000-000000000006";
const driver = "fixture-driver-a";
const pair = await webcrypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"],
);
assert.equal(pair.privateKey.extractable, false);
const der = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey));
const fingerprint = hash(der);
const issuedAtMs = Date.now();
const issued = Object.freeze({
  challengeId, deviceRowId: device, authSubject: actor, driverId: driver,
  generation: "24", nonce: randomBytes(32).toString("base64url"),
  keyFingerprint: fingerprint, issuedAtMs, expiresAtMs: issuedAtMs + 120_000,
});
const transcript = hash(possessionChallengeBytes(issued));
const nonceHash = hash(Buffer.from(issued.nonce, "base64url"));
// This is a synthetic, already-approved enrollment, not a real approval writer.
sql(`
BEGIN;
INSERT INTO public.fixture_rotation_approval
VALUES (:'request'::uuid, :'device'::uuid, :'driver', :'actor', :'transcript',
  24, to_timestamp(:'expiry'::bigint / 1000.0));
INSERT INTO public.fixture_possession_challenge
(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce',:'fingerprint',:'transcript',
  to_timestamp(:'expiry'::bigint / 1000.0));
COMMIT;
`, {request,device,driver,actor,transcript,challenge:challengeId,nonce:nonceHash,
  fingerprint,expiry:issued.expiresAtMs});
function snapshot() {
  return JSON.parse(sql(`
SELECT json_build_object(
  'generation', (SELECT generation::text FROM public.device_credential_authority),
  'receiptCount', (SELECT count(*) FROM public.fixture_rotation_receipt),
  'consumed', (SELECT consumed_at IS NOT NULL FROM public.fixture_possession_challenge
    WHERE challenge_id=:'challenge'::uuid),
  'revoked', (SELECT revoked_at IS NOT NULL FROM public.device_credential_authority)
);
`, {challenge:challengeId}));
}
const before = snapshot();
assert.deepEqual(before,{generation:"24",receiptCount:4,consumed:false,revoked:true});
const proof = Buffer.from(await webcrypto.subtle.sign(
  { name: "ECDSA", hash: "SHA-256" },
  pair.privateKey, Uint8Array.from(possessionChallengeBytes(issued)),
)).toString("base64url");

// Simulates the server-only bridge. The client never supplies an authorization
// boolean, trusted fingerprint, transcript hash, actor or expected generation.
// The nonce and issue time are retained by this disposable server fixture.
// Production needs durable server-issued challenge material and actor/session binding.
function consume(input) {
  const raw = sql(`
SELECT json_build_object(
  'request',a.request_id,'device',a.device_row_id,'driver',a.driver_id,
  'actor',a.actor_id,'generation',a.expected_generation::text,
  'requestHash',a.request_hash,'challenge',c.challenge_id,
  'nonceHash',c.nonce_hash,'fingerprint',c.key_fingerprint,
  'transcript',c.transcript_hash,'expiry',(extract(epoch FROM c.expires_at)*1000)::bigint
)
FROM public.fixture_possession_challenge c
JOIN public.fixture_rotation_approval a ON a.request_id=c.request_id
WHERE c.challenge_id=:'challenge'::uuid;
`, {challenge:challengeId});
  if (!raw) return "DENIED";
  const stored = JSON.parse(raw);
  if (stored.actor !== actor || stored.request !== request ||
      input.nonce !== issued.nonce ||
      hash(Buffer.from(input.nonce, "base64url")) !== stored.nonceHash) {
    return "DENIED";
  }
  const challenge = Object.freeze({
    challengeId: stored.challenge, deviceRowId: stored.device,
    authSubject: stored.actor, driverId: stored.driver, generation: stored.generation,
    nonce: issued.nonce, keyFingerprint: stored.fingerprint,
    issuedAtMs: issued.issuedAtMs, expiresAtMs: stored.expiry,
  });
  if (!verifyDevicePossession(challenge, stored.fingerprint,
    input.spki, input.signature, Date.now())) return "DENIED";
  const verifiedTranscript = hash(possessionChallengeBytes(challenge));
  if (verifiedTranscript !== stored.transcript ||
      verifiedTranscript !== stored.requestHash) return "DENIED";
  // All mutable authorization conditions are rechecked in the SQL transaction.
  // Immutable challenge/approval rows bind the verified transcript to this call.
  return sql(`
SELECT public.fixture_consume_verified_possession(
  :'challenge'::uuid,:'request'::uuid,:'actor'::uuid,:'entity'::uuid,
  :'device'::uuid,:'driver',:'request_hash',:'fingerprint',:'transcript'
);
`, {challenge:stored.challenge,request:stored.request,actor,entity,
    device:stored.device,driver:stored.driver,request_hash:stored.requestHash,
    fingerprint:stored.fingerprint,transcript:verifiedTranscript});
}
const input = {nonce:issued.nonce,spki:der.toString("base64url"),signature:proof};
const corrupted = Buffer.from(proof,"base64url");
corrupted[0] ^= 1;
assert.equal(consume({...input,signature:corrupted.toString("base64url"),verified:true}),"DENIED");
assert.equal(consume({...input,nonce:randomBytes(32).toString("base64url")}),"DENIED");
const other = await webcrypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"],
);
const otherDer = Buffer.from(await webcrypto.subtle.exportKey("spki",other.publicKey));
const otherProof = Buffer.from(await webcrypto.subtle.sign(
  { name:"ECDSA", hash:"SHA-256" },other.privateKey,
  Uint8Array.from(possessionChallengeBytes(issued)),
));
assert.equal(consume({...input,spki:otherDer.toString("base64url"),
  signature:otherProof.toString("base64url")}),"DENIED");
assert.deepEqual(snapshot(),before);
assert.equal(consume(input),"COMMITTED_NEW");
const committed = {generation:"25",receiptCount:5,consumed:true,revoked:false};
assert.deepEqual(snapshot(),committed);
assert.equal(consume(input),"COMMITTED_REPLAY");
assert.deepEqual(snapshot(),committed);
sql("UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='fixture-hardware'; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='fixture-hardware';");
assert.equal(consume(input),"DENIED");
assert.deepEqual(snapshot(),{generation:"27",receiptCount:5,consumed:true,revoked:true});
console.log("TAD_DEVICE_POSSESSION_CRYPTO_SQL_BRIDGE_PASS");
