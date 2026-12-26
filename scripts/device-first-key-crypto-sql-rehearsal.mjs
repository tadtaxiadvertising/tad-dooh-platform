// Disposable integration fixture. Never connect to a production database.
import assert from "node:assert/strict";
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  firstKeyChallengeBytes,
  possessionChallengeBytes,
  verifyDeviceFirstKey,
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
    input: statement, encoding: "utf8", timeout: 20_000,
  }).trim();
}
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const actor = "30000000-0000-4000-8000-000000000004";
const entity = "20000000-0000-4000-8000-000000000004";
const driver = "fixture-driver-a";
assert.equal(sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text;"), "tad_device_credential_fixture:true");

// This process knows no generated private key or in-memory challenge state.
// Only the immutable server-side approval and persisted material are trusted.
function consume(input) {
  if (typeof input.approvalId !== "string" ||
      input.approvalId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.approvalId)) {
    return "DENIED";
  }
  const raw = sql(`
SELECT json_build_object(
  'approvalId',a.approval_id,'deviceRowId',a.device_row_id,
  'authSubject',a.auth_subject,'driverId',a.driver_id,
  'keyFingerprint',a.key_fingerprint,'transcript',a.transcript_hash,
  'expiresAtMs',(extract(epoch FROM a.expires_at)*1000)::bigint,
  'nonce',m.nonce,'issuedAtMs',m.issued_at_ms,
  'invalidated',a.invalidated_at IS NOT NULL
)
FROM public.fixture_first_key_approval a
JOIN public.fixture_first_key_material m USING(approval_id)
WHERE a.approval_id=:'approval'::uuid;
`, {approval:input.approvalId});
  if (!raw) return "DENIED";
  const stored = JSON.parse(raw);
  if (stored.invalidated || stored.authSubject !== actor ||
      input.nonce !== stored.nonce || stored.driverId !== driver) return "DENIED";
  const challenge = Object.freeze({
    approvalId:stored.approvalId,deviceRowId:stored.deviceRowId,
    authSubject:stored.authSubject,driverId:stored.driverId,
    nonce:stored.nonce,keyFingerprint:stored.keyFingerprint,
    issuedAtMs:stored.issuedAtMs,expiresAtMs:stored.expiresAtMs,
  });
  if (!verifyDeviceFirstKey(challenge,stored.keyFingerprint,
    input.spki,input.signature,Date.now())) return "DENIED";
  const transcript = hash(firstKeyChallengeBytes(challenge));
  if (transcript !== stored.transcript) return "DENIED";
  // All mutable authorization checks remain in the existing atomic SQL writer.
  return sql(`
SELECT public.fixture_enroll_first_key(
  :'approval'::uuid,:'actor'::uuid,:'entity'::uuid,:'device'::uuid,
  :'driver',:'fingerprint',:'transcript'
);
`, {approval:stored.approvalId,actor,entity,device:stored.deviceRowId,
    driver:stored.driverId,fingerprint:stored.keyFingerprint,transcript});
}
if (process.argv[3] === "consume") {
  console.log(consume(JSON.parse(readFileSync(0,"utf8"))));
  process.exit(0);
}
assert.equal(process.argv.length,3);

// Immutable material survives an issuer restart. This is fixture DDL only.
sql(`
CREATE TABLE public.fixture_first_key_material (
  approval_id uuid PRIMARY KEY REFERENCES public.fixture_first_key_approval(approval_id) ON DELETE RESTRICT,
  nonce text NOT NULL UNIQUE CHECK(length(nonce)=43 AND nonce ~ '^[A-Za-z0-9_-]+$'),
  issued_at_ms bigint NOT NULL CHECK(issued_at_ms>=0)
);
ALTER TABLE public.fixture_first_key_material ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fixture_first_key_material FROM PUBLIC, anon, authenticated, service_role, fixture_device_writer, fixture_fence_executor;
CREATE TRIGGER fixture_first_key_material_immutable BEFORE UPDATE OR DELETE ON public.fixture_first_key_material
FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
CREATE TRIGGER fixture_first_key_material_no_truncate BEFORE TRUNCATE ON public.fixture_first_key_material
FOR EACH STATEMENT EXECUTE FUNCTION public.fixture_reject_receipt_mutation();
`);
async function prepare(device, approvalId, hardware) {
  const pair = await webcrypto.subtle.generateKey(
    {name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"],
  );
  assert.equal(pair.privateKey.extractable,false);
  const der = Buffer.from(await webcrypto.subtle.exportKey("spki",pair.publicKey));
  const issuedAtMs = Date.now();
  const challenge = Object.freeze({
    approvalId,deviceRowId:device,authSubject:actor,driverId:driver,
    nonce:randomBytes(32).toString("base64url"),keyFingerprint:hash(der),
    issuedAtMs,expiresAtMs:issuedAtMs+120_000,
  });
  // Synthetic operator approval. No live actor or physical ceremony.
  sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'device'::uuid,:'hardware',:'driver','OPERATIVO',false);
SELECT id FROM public.devices WHERE id=:'device'::uuid FOR UPDATE;
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'device'::uuid,:'driver',:'actor'::uuid,
  :'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material
VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{device,hardware,driver,approval:approvalId,actor,fingerprint:challenge.keyFingerprint,
    transcript:hash(firstKeyChallengeBytes(challenge)),expiry:challenge.expiresAtMs,
    nonce:challenge.nonce,issued:issuedAtMs});
  async function sign(bytes) {
    return Buffer.from(await webcrypto.subtle.sign(
      {name:"ECDSA",hash:"SHA-256"},pair.privateKey,Uint8Array.from(bytes),
    )).toString("base64url");
  }
  return {
    input:{approvalId,nonce:challenge.nonce,spki:der.toString("base64url"),
      signature:await sign(firstKeyChallengeBytes(challenge))},
    rotationSignature:await sign(possessionChallengeBytes({
      ...challenge,challengeId:approvalId,generation:"1",
    })),
  };
}
function invoke(input) {
  return execFileSync(process.execPath,[
    "--experimental-strip-types",fileURLToPath(import.meta.url),container,"consume",
  ],{input:JSON.stringify(input),encoding:"utf8",timeout:30_000}).trim();
}
function snapshot(device) {
  return JSON.parse(sql(`
SELECT json_build_object(
 'authority',(SELECT generation::text FROM public.device_credential_authority WHERE device_row_id=:'device'::uuid),
 'revoked',(SELECT revoked_at IS NOT NULL FROM public.device_credential_authority WHERE device_row_id=:'device'::uuid),
 'receipts',(SELECT count(*) FROM public.fixture_first_key_receipt WHERE device_row_id=:'device'::uuid)
);
`,{device}));
}
const device = "00000000-0000-4000-8000-000000000006";
const approved = await prepare(device,"60000000-0000-4000-8000-000000000006","first-key-real-proof");
const empty = {authority:null,revoked:null,receipts:0};
assert.deepEqual(snapshot(device),empty);
const corrupt = Buffer.from(approved.input.signature,"base64url");
corrupt[0] ^= 1;
assert.equal(invoke({...approved.input,signature:corrupt.toString("base64url"),verified:true}),"DENIED");
assert.equal(invoke({...approved.input,signature:approved.rotationSignature}),"DENIED");
assert.equal(invoke({...approved.input,nonce:randomBytes(32).toString("base64url")}),"DENIED");
assert.deepEqual(snapshot(device),empty);
assert.equal(invoke(approved.input),"COMMITTED_NEW");
const committed = {authority:"1",revoked:false,receipts:1};
assert.deepEqual(snapshot(device),committed);
assert.equal(invoke(approved.input),"COMMITTED_REPLAY");
assert.deepEqual(snapshot(device),committed);

// A valid old signature cannot resurrect a pending approval after owner ABA.
const staleDevice = "00000000-0000-4000-8000-000000000007";
const stale = await prepare(staleDevice,"60000000-0000-4000-8000-000000000007","first-key-real-aba");
assert.equal(invoke({...stale.input,approvalId:approved.input.approvalId}),"DENIED");
sql("UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE device_id='first-key-real-aba'; UPDATE public.devices SET driver_id_text_217='fixture-driver-a' WHERE device_id='first-key-real-aba';");
assert.equal(invoke(stale.input),"DENIED");
assert.deepEqual(snapshot(staleDevice),empty);
sql("UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE device_id='first-key-real-proof'; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE device_id='first-key-real-proof';");
assert.equal(invoke(approved.input),"DENIED");
assert.deepEqual(snapshot(device),{authority:"3",revoked:true,receipts:1});
console.log("TAD_DEVICE_FIRST_KEY_CRYPTO_SQL_BRIDGE_PASS");
