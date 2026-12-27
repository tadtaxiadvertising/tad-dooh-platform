"use strict";
// Isolated bridge from the existing enrollment writer to the actual signed receiver.
const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs");
const {execFileSync}=require("node:child_process");
const {createHash,randomBytes,randomUUID,webcrypto}=require("node:crypto");
// Keep the actual entry point and package resolution identical in preflight
// and in the full fixture. No client generation, fallback import or DB query
// occurs in preflight. Capture only paths relative to the repository.
const api=path.resolve(__dirname,".."),root=path.resolve(api,"../..");
function loadPrisma(){
  const resolved=require.resolve("@prisma/client");
  const real=fs.realpathSync(resolved);
  const generated=require("node:module").createRequire(resolved);
  let generatedPath=null;
  try{generatedPath=path.relative(root,generated.resolve(".prisma/client/default"));}catch(error){
    if(error.code!=="MODULE_NOT_FOUND")throw error;
  }
  console.log("TAD_POP_ENROLLED_KEY_PRISMA_RESOLUTION "+JSON.stringify({
    cwd:path.relative(root,process.cwd()),entry:path.relative(root,resolved),
    real:path.relative(root,real),generated:generatedPath,
    samePath:resolved===real,
    inheritedPreserveSymlinks:/(?:^|\s)--preserve-symlinks(?:\s|=|$)/.test(process.env.NODE_OPTIONS||""),
    inheritedPreserveMain:/(?:^|\s)--preserve-symlinks-main(?:\s|=|$)/.test(process.env.NODE_OPTIONS||""),
    explicitCanonicalResolution:process.execArgv.includes("--no-preserve-symlinks")&&process.execArgv.includes("--no-preserve-symlinks-main"),
  }));
  assert.equal(resolved,real,"Expected canonical pnpm package resolution");
  assert.ok(generatedPath,"Generated Prisma client must resolve from the canonical package");
  const client=require("@prisma/client");
  assert.equal(typeof client.PrismaClient,"function");
  assert.equal(client.Prisma.prismaVersion.client,"5.22.0");
  return client;
}
if(process.argv.length===3&&process.argv[2]==="--prisma-preflight"){
  loadPrisma();
  console.log("TAD_POP_ENROLLED_KEY_PRISMA_CLIENT_PASS");
  process.exit(0);
}
const [container,socket]=process.argv.slice(2);
assert.equal(process.argv.length,4);
assert.match(container,/^tad-device-authority-[0-9]+-[0-9]+$/);
assert.match(socket,/^\/tmp\/tad-enrolled-key-[A-Za-z0-9]+\/sock$/);
const db="tad_device_credential_fixture";
assert.ok(fs.statSync(socket).isDirectory());
function sql(statement,values={}){
  const args=["exec","-i",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",db];
  for(const [key,value] of Object.entries(values)){
    assert.match(key,/^[a-z_]+$/);
    args.push("-v",key+"="+String(value));
  }
  return execFileSync("docker",[...args,"-f","-"],{input:statement,encoding:"utf8",timeout:20000}).trim();
}

const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const actor="30000000-0000-4000-8000-000000000004",entity="20000000-0000-4000-8000-000000000004",driver="fixture-driver-a";
const device=randomUUID(),approvalId=randomUUID(),hardware="fixture-playback-enrolled";
const url=new URL("postgresql://postgres@localhost/"+db);
url.searchParams.set("host",socket);
url.searchParams.set("connection_limit","2");
url.searchParams.set("sslmode","disable");
process.env.DATABASE_URL=url.href;
const {PrismaClient}=loadPrisma();

require("reflect-metadata");
require("ts-node").register({transpileOnly:true,project:path.join(api,"tsconfig.json")});
const {firstKeyChallengeBytes,verifyDeviceFirstKey}=require("../src/modules/device/device-possession-proof.candidate.ts");
const {SignedPlaybackReceiptCandidate,signedPlaybackBytes}=require("../src/modules/telemetry/playback-signed-receipt.candidate.ts");
console.log("TAD_POP_ENROLLED_KEY_PRISMA_CLIENT_PASS");
// Load the real receiver and Prisma once, before any fixture subprocess.
// No database access until the existing isolated SQL chain succeeds.
execFileSync("bash",[path.join(root,"scripts/pop-enrolled-key-bridge-setup.sh"),container,socket],{
  cwd:root,stdio:"inherit",timeout:300000
});
assert.ok(fs.statSync(path.join(socket,".s.PGSQL.5432")).isSocket());
assert.equal(sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text"),db+":true");
const first=new PrismaClient({datasources:{db:{url:url.href}}});
const second=new PrismaClient({datasources:{db:{url:url.href}}});
async function key(){
  const pair=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  assert.equal(pair.privateKey.extractable,false);
  const der=Buffer.from(await webcrypto.subtle.exportKey("spki",pair.publicKey));
  return {pair,spki:der.toString("base64url"),fingerprint:hash(der)};
}
async function sign(key,bytes){
  return Buffer.from(await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.pair.privateKey,Uint8Array.from(bytes))).toString("base64url");
}
async function main(){
  for(const client of [first,second]){
    assert.deepEqual(await client.$queryRaw`SELECT current_database() AS db, inet_server_addr() IS NULL AS socket`,[{db,socket:true}]);
  }
  const approved=await key(),other=await key();
  const issuedAtMs=Date.now();
  const challenge={approvalId,deviceRowId:device,authSubject:actor,driverId:driver,nonce:randomBytes(32).toString("base64url"),keyFingerprint:approved.fingerprint,issuedAtMs,expiresAtMs:issuedAtMs+120000};
  const transcript=hash(firstKeyChallengeBytes(challenge));
  sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'device'::uuid,:'hardware',:'driver','OPERATIVO',false);
SELECT id FROM public.devices WHERE id=:'device'::uuid FOR UPDATE;
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{device,hardware,driver,approval:approvalId,actor,fingerprint:approved.fingerprint,transcript,expiry:challenge.expiresAtMs,nonce:challenge.nonce,issued:issuedAtMs});
  const enrollment={approvalId,nonce:challenge.nonce,spki:approved.spki,signature:await sign(approved,firstKeyChallengeBytes(challenge))};
  const invoke=input=>execFileSync(process.execPath,["--experimental-strip-types",path.join(root,"scripts/device-first-key-crypto-sql-rehearsal.mjs"),container,"consume"],{input:JSON.stringify(input),encoding:"utf8",timeout:30000}).trim();
  const receiver=new SignedPlaybackReceiptCandidate(second);
  const event={deviceRowId:device,generation:"1",deviceId:hardware,eventId:randomUUID(),videoId:"historical-fixture",eventType:"END",occurredAtMs:1700000000123,lat:null,lng:0};
  const body=Buffer.from(JSON.stringify([event]));
  async function proof(key=approved){
    const fields={deviceRowId:device,generation:"1",issuedAtMs:Date.now()};
    return {...fields,publicKeySpki:key.spki,signature:await sign(key,signedPlaybackBytes(fields,body))};
  }
  const readBinding=client=>client.$queryRaw`SELECT device_row_id AS "deviceRowId", driver_id AS "driverId", generation::text AS generation,key_fingerprint AS fingerprint FROM public.device_playback_first_key_binding WHERE device_row_id=${device}::uuid`;
  const expected=[{deviceRowId:device,driverId:driver,generation:"1",fingerprint:approved.fingerprint}];
  const snapshot=()=>second.$queryRaw`SELECT
    (SELECT count(*)::int FROM public.device_credential_authority WHERE device_row_id=${device}::uuid) AS authority,
    (SELECT count(*)::int FROM public.fixture_first_key_receipt WHERE device_row_id=${device}::uuid) AS receipts,
    (SELECT count(*)::int FROM public.playback_event_receipts WHERE device_row_id=${device}::uuid) AS playback`;
  const empty=[{authority:0,receipts:0,playback:0}];
  assert.deepEqual(await readBinding(second),[]);
  assert.deepEqual(await snapshot(),empty);
  await assert.rejects(receiver.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
  assert.equal(invoke({...enrollment,signature:await sign(other,firstKeyChallengeBytes(challenge))}),"DENIED");
  assert.deepEqual(await snapshot(),empty);
  assert.ok(verifyDeviceFirstKey(challenge,approved.fingerprint,enrollment.spki,enrollment.signature,Date.now()));
  // Execute the actual enrollment writer, with verified values, then force
  // rollback. The other session must not see an uncommitted binding.
  await assert.rejects(first.$transaction(async tx=>{
    const result=await tx.$queryRaw`SELECT public.fixture_enroll_first_key(${approvalId}::uuid,${actor}::uuid,${entity}::uuid,${device}::uuid,${driver},${approved.fingerprint},${transcript}) AS status`;
    assert.deepEqual(result,[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await readBinding(tx),expected);
    assert.deepEqual(await readBinding(second),[]);
    await assert.rejects(receiver.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
    throw new Error("fixture-enrollment-rollback");
  },{timeout:15000}),/fixture-enrollment-rollback/);
  assert.deepEqual(await snapshot(),empty);
  assert.deepEqual(await readBinding(second),[]);
  // Reuse the existing cryptographic enrollment verifier in a fresh process.
  assert.equal(invoke(enrollment),"COMMITTED_NEW");
  assert.equal(invoke(enrollment),"COMMITTED_REPLAY");
  assert.deepEqual(await readBinding(second),expected);
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:0}]);
  await assert.rejects(receiver.receive(await proof(other),body),/POP_SIGNED_PROOF_DENIED/);
  await assert.rejects(first.$executeRaw`UPDATE public.device_playback_first_key_binding SET key_fingerprint=${other.fingerprint} WHERE device_row_id=${device}::uuid`);
  await assert.rejects(first.$executeRaw`UPDATE public.fixture_first_key_receipt SET key_fingerprint=${other.fingerprint} WHERE device_row_id=${device}::uuid`);
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) WHERE has_table_privilege(r.name,'public.device_playback_first_key_binding','SELECT') OR has_table_privilege(r.name,'public.device_playback_first_key_binding','INSERT')"),"0");
  const signed=await proof();
  assert.deepEqual(await receiver.receive(signed,body),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_NEW",event}]});
  assert.deepEqual(await new SignedPlaybackReceiptCandidate(first).receive(signed,body),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_REPLAY",event}]});
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:1}]);
  console.log("TAD_POP_ENROLLED_KEY_ATOMIC_BRIDGE_PASS");
  sql("UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=:'device'::uuid; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=:'device'::uuid;",{device});
  assert.equal(sql("SELECT generation::text || ':' || (revoked_at IS NOT NULL)::text FROM public.device_credential_authority WHERE device_row_id=:'device'::uuid",{device}),"3:true");
  assert.deepEqual(await readBinding(second),expected);
  assert.equal(invoke(enrollment),"DENIED");
  await assert.rejects(receiver.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:1}]);
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  console.log("TAD_POP_ENROLLED_KEY_LIFECYCLE_PASS");
}
main().finally(async()=>{
  const results=await Promise.allSettled([first.$disconnect(),second.$disconnect()]);
  for(const result of results)if(result.status==="rejected")throw result.reason;
}).then(()=>console.log("TAD_POP_ENROLLED_KEY_BRIDGE_PASS")).catch(error=>{console.error("Disposable enrolled-key bridge failed:",error.message);process.exitCode=1;});
