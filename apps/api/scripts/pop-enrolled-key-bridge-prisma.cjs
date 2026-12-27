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
function jwtPreflight(stage){
  const makeRequire=require("node:module").createRequire;
  const entry=require.resolve("jsonwebtoken");
  const real=fs.realpathSync(entry);
  // Diagnose both actual and canonical dependency resolution without
  // switching entry points, supplying fallback paths or changing packages.
  function dependency(from,name){
    try{
      const resolved=makeRequire(from).resolve(name);
      return {entry:path.relative(root,resolved),real:path.relative(root,fs.realpathSync(resolved))};
    }catch(error){return {code:error.code||"RESOLUTION_FAILED"};}
  }
  console.log("TAD_POP_JWT_RESOLUTION "+JSON.stringify({
    stage,entry:path.relative(root,entry),real:path.relative(root,real),
    jws:dependency(entry,"jws"),canonicalJws:dependency(real,"jws")
  }));
  const jwt=require("jsonwebtoken");
  assert.equal(typeof jwt.verify,"function");
  assert.equal(typeof jwt.sign,"function");
  return jwt;
}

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

const jwtBeforeRegistration=jwtPreflight("before-ts-node");
require("reflect-metadata");
require("ts-node").register({transpileOnly:true,project:path.join(api,"tsconfig.json")});
assert.equal(jwtPreflight("after-ts-node"),jwtBeforeRegistration);
const {PlaybackDeviceCredentialCandidate}=require("../src/modules/telemetry/playback-device-credential.candidate.ts");
assert.equal(typeof PlaybackDeviceCredentialCandidate,"function");
console.log("TAD_POP_JWT_PREFLIGHT_PASS");
const {firstKeyChallengeBytes,verifyDeviceFirstKey,possessionChallengeBytes,verifyDevicePossession}=require("../src/modules/device/device-possession-proof.candidate.ts");
const {SignedPlaybackReceiptCandidate,RotatedSignedPlaybackReceiptCandidate,signedPlaybackBytes}=require("../src/modules/telemetry/playback-signed-receipt.candidate.ts");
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
  // Install only in the isolated bridge, after the inherited SQL chain.
  sql(fs.readFileSync(path.join(root,"apps/api/prisma/candidates/device-lifecycle-revocation-provenance.contract.sql"),"utf8"));
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) AS p(privilege) WHERE has_table_privilege(r.name,'public.fixture_device_lifecycle_revocation',p.privilege)"),"0");
  const lifecycle=client=>client.$queryRaw`SELECT source_generation::text AS source,generation::text AS generation,
    authority_driver_id AS "authorityDriver",previous_owner AS "previousOwner",next_owner AS "nextOwner",
    previous_status AS "previousStatus",next_status AS "nextStatus",hardware_changed AS "hardwareChanged"
    FROM public.fixture_device_lifecycle_revocation WHERE device_row_id=${device}::uuid ORDER BY generation::bigint`;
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
  const rotatingReceiver=new RotatedSignedPlaybackReceiptCandidate(second);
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
  assert.deepEqual(await rotatingReceiver.receive(signed,body),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_REPLAY",event}]});
  console.log("TAD_POP_ENROLLED_KEY_ATOMIC_BRIDGE_PASS");
  assert.deepEqual(await lifecycle(second),[]);
  await first.$executeRaw`UPDATE public.devices SET status_enum_217=status_enum_217,is_online=true WHERE id=${device}::uuid`;
  assert.deepEqual(await lifecycle(second),[]);
  const revoked2={source:"1",generation:"2",authorityDriver:driver,previousOwner:driver,nextOwner:driver,
    previousStatus:"OPERATIVO",nextStatus:"BLOQUEADO",hardwareChanged:false};
  const revoked3={...revoked2,source:"2",generation:"3",previousStatus:"BLOQUEADO",nextStatus:"OPERATIVO"};
  await assert.rejects(first.$transaction(async tx=>{
    await tx.$executeRaw`UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=${device}::uuid`;
    assert.deepEqual(await lifecycle(tx),[revoked2]);
    assert.deepEqual(await lifecycle(second),[]);
    throw new Error("fixture-lifecycle-provenance-rollback");
  },{timeout:15000}),/fixture-lifecycle-provenance-rollback/);
  assert.deepEqual(await lifecycle(second),[]);
  assert.equal(sql("SELECT generation::text || ':' || (revoked_at IS NOT NULL)::text FROM public.device_credential_authority WHERE device_row_id=:'device'::uuid",{device}),"1:false");

  sql("UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=:'device'::uuid; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=:'device'::uuid;",{device});
  assert.equal(sql("SELECT generation::text || ':' || (revoked_at IS NOT NULL)::text FROM public.device_credential_authority WHERE device_row_id=:'device'::uuid",{device}),"3:true");
  assert.deepEqual(await readBinding(second),expected);
  assert.equal(invoke(enrollment),"DENIED");
  await assert.rejects(receiver.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:1}]);
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");

  assert.deepEqual(await lifecycle(second),[revoked2,revoked3]);
  await assert.rejects(first.$executeRaw`UPDATE public.fixture_device_lifecycle_revocation SET previous_status='ALTERED' WHERE device_row_id=${device}::uuid`);
  await assert.rejects(first.$executeRaw`DELETE FROM public.fixture_device_lifecycle_revocation WHERE device_row_id=${device}::uuid`);
  await assert.rejects(first.$executeRaw`TRUNCATE public.fixture_device_lifecycle_revocation`);
  assert.deepEqual(await lifecycle(second),[revoked2,revoked3]);
  // Owner/hardware changes are not interchangeable with same-owner status gaps.
  await assert.rejects(first.$transaction(async tx=>{
    await tx.$executeRaw`UPDATE public.devices SET driver_id_text_217='fixture-driver-b',device_id='fixture-lifecycle-replacement' WHERE id=${device}::uuid`;
    assert.deepEqual(await lifecycle(tx),[revoked2,revoked3,{
      source:"3",generation:"4",authorityDriver:driver,previousOwner:driver,nextOwner:"fixture-driver-b",
      previousStatus:"OPERATIVO",nextStatus:"OPERATIVO",hardwareChanged:true}]);
    assert.deepEqual(await lifecycle(second),[revoked2,revoked3]);
    throw new Error("fixture-owner-hardware-rollback");
  },{timeout:15000}),/fixture-owner-hardware-rollback/);
  assert.deepEqual(await lifecycle(second),[revoked2,revoked3]);
  console.log("TAD_DEVICE_LIFECYCLE_REVOCATION_PROVENANCE_PASS");
  console.log("TAD_POP_ENROLLED_KEY_LIFECYCLE_PASS");
  // The initial enrollment is still immutable, but its authority is revoked.
  // An explicitly approved new key must be proven and committed by rotation.
  const request=randomUUID(),challengeId=randomUUID(),rotationNow=Date.now();
  const rotation={challengeId,deviceRowId:device,authSubject:actor,driverId:driver,
    generation:"3",nonce:randomBytes(32).toString("base64url"),keyFingerprint:other.fingerprint,
    issuedAtMs:rotationNow,expiresAtMs:rotationNow+120000};
  const rotationHash=hash(possessionChallengeBytes(rotation));
  sql(`
BEGIN;
INSERT INTO public.fixture_rotation_approval
VALUES (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'transcript',3,to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce_hash',:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_rotation_challenge_material(challenge_id,nonce,issued_at_ms)
VALUES (:'challenge'::uuid,:'material_nonce',:'issued'::bigint);
COMMIT;
`,{request,device,driver,actor,transcript:rotationHash,expiry:rotation.expiresAtMs,
    challenge:challengeId,nonce_hash:hash(Buffer.from(rotation.nonce,"base64url")),fingerprint:other.fingerprint,
    material_nonce:rotation.nonce,issued:rotation.issuedAtMs});
  const history=client=>client.$queryRaw`SELECT generation::text AS generation,key_fingerprint AS fingerprint,source
    FROM public.fixture_playback_verified_key_history WHERE device_row_id=${device}::uuid ORDER BY generation::bigint`;
  const current=client=>client.$queryRaw`SELECT generation::text AS generation,key_fingerprint AS fingerprint,source
    FROM public.fixture_playback_current_key WHERE device_row_id=${device}::uuid`;
  // Fixture-only projection from an independently committed snapshot.
  // The synthetic actor/owner inputs are not real session authentication.
  // A recovered response is always a replay acknowledgement, not a token.
  const confirmationProjection=(client,scope={request,device,driver,actor})=>client.$queryRaw`
    SELECT 'TAD-ROTATION-CONFIRMATION-V1'::text AS version,
      'COMMITTED_REPLAY'::text AS outcome,
      r.request_id AS "requestId",r.device_row_id AS "deviceRowId",
      r.driver_id AS "ownerId",a.expected_generation::text AS "sourceGeneration",
      r.generation::text AS generation,k.key_fingerprint AS fingerprint
    FROM public.fixture_rotation_receipt r
    JOIN public.fixture_rotation_approval a ON a.request_id=r.request_id
      AND a.device_row_id=r.device_row_id AND a.driver_id=r.driver_id
      AND a.actor_id=r.actor_id AND a.request_hash=r.request_hash
      AND a.expected_generation=r.generation-1
    JOIN public.fixture_possession_challenge c ON c.request_id=r.request_id
      AND c.transcript_hash=a.request_hash
    JOIN public.fixture_rotation_challenge_material m ON m.challenge_id=c.challenge_id
    JOIN public.fixture_playback_signed_current_key k ON k.device_row_id=r.device_row_id
      AND k.driver_id=r.driver_id AND k.generation=r.generation
      AND k.key_fingerprint=c.key_fingerprint
    WHERE r.request_id=${scope.request}::uuid AND r.device_row_id=${scope.device}::uuid
      AND r.driver_id=${scope.driver} AND r.actor_id=${scope.actor}
      AND c.consumed_at IS NOT NULL AND r.committed_at<=c.consumed_at
      AND c.consumed_at<c.expires_at AND r.committed_at<a.expires_at`;
  const expectedConfirmation={version:"TAD-ROTATION-CONFIRMATION-V1",outcome:"COMMITTED_REPLAY",
    requestId:request,deviceRowId:device,ownerId:driver,sourceGeneration:"3",generation:"4",
    fingerprint:other.fingerprint};
  const initial=[{generation:"1",fingerprint:approved.fingerprint,source:"FIRST_KEY"}];
  const rotated={generation:"4",fingerprint:other.fingerprint,source:"ROTATION"};
  const rotatedEvent={...event,generation:"4",eventId:randomUUID()};
  const rotatedBody=Buffer.from(JSON.stringify([rotatedEvent]));
  async function generationProof(key,generation,payload){
    const fields={deviceRowId:device,generation,issuedAtMs:Date.now()};
    return {...fields,publicKeySpki:key.spki,signature:await sign(key,signedPlaybackBytes(fields,payload))};
  }
  const rotatedProof=()=>generationProof(other,"4",rotatedBody);
  await assert.rejects(rotatingReceiver.receive(await rotatedProof(),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await history(second),initial);
  assert.deepEqual(await current(second),[]);
  const rotationState=()=>second.$queryRaw`SELECT a.generation::text AS generation,a.revoked_at IS NOT NULL AS revoked,
    c.consumed_at IS NOT NULL AS consumed,
    (SELECT count(*)::int FROM public.fixture_rotation_receipt WHERE request_id=${request}::uuid) AS receipts
    FROM public.device_credential_authority a CROSS JOIN public.fixture_possession_challenge c
    WHERE a.device_row_id=${device}::uuid AND c.challenge_id=${challengeId}::uuid`;
  assert.deepEqual(await confirmationProjection(second),[]);
  const before=[{generation:"3",revoked:true,consumed:false,receipts:0}];
  assert.deepEqual(await rotationState(),before);
  // Reconstruct immutable server approval/challenge fields; never trust a
  // caller's expected fingerprint, actor, generation or transcript hash.
  const stored=await second.$queryRaw`SELECT a.request_id AS request,a.device_row_id AS device,a.driver_id AS driver,
    a.actor_id AS actor,a.expected_generation::text AS generation,a.request_hash AS "requestHash",
    c.challenge_id AS "challengeId",c.key_fingerprint AS fingerprint,c.transcript_hash AS transcript,
    c.nonce_hash AS "nonceHash",(extract(epoch FROM c.expires_at)*1000)::bigint AS expiry
    FROM public.fixture_rotation_approval a JOIN public.fixture_possession_challenge c USING(request_id)
    WHERE c.challenge_id=${challengeId}::uuid`;
  assert.equal(stored.length,1);
  const row=stored[0];
  assert.equal(row.actor,actor);
  assert.equal(row.nonceHash,hash(Buffer.from(rotation.nonce,"base64url")));
  const bound={challengeId:row.challengeId,deviceRowId:row.device,authSubject:row.actor,
    driverId:row.driver,generation:row.generation,nonce:rotation.nonce,keyFingerprint:row.fingerprint,
    issuedAtMs:rotation.issuedAtMs,expiresAtMs:Number(row.expiry)};
  const signedBytes=possessionChallengeBytes(bound);
  assert.equal(hash(signedBytes),row.transcript);
  assert.equal(row.transcript,row.requestHash);
  const rotationProof=await sign(other,signedBytes);
  assert.equal(verifyDevicePossession(bound,row.fingerprint,approved.spki,await sign(approved,signedBytes),Date.now()),false);
  assert.deepEqual(await rotationState(),before);
  assert.equal(verifyDevicePossession(bound,row.fingerprint,other.spki,rotationProof,Date.now()),true);
  const consume=client=>client.$queryRaw`SELECT public.fixture_consume_verified_possession(
    ${row.challengeId}::uuid,${row.request}::uuid,${row.actor}::uuid,${entity}::uuid,
    ${row.device}::uuid,${row.driver},${row.requestHash},${row.fingerprint},${row.transcript}) AS status`;
  await assert.rejects(first.$transaction(async tx=>{
    assert.deepEqual(await consume(tx),[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await current(tx),[rotated]);
    // The independent reader must never expose a provisional confirmation.
    assert.deepEqual(await confirmationProjection(second),[]);
    assert.deepEqual(await current(second),[]);
    assert.deepEqual(await history(second),initial);
    await assert.rejects(rotatingReceiver.receive(await rotatedProof(),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
    throw new Error("fixture-rotation-rollback");
  },{timeout:15000}),/fixture-rotation-rollback/);
  assert.deepEqual(await rotationState(),before);
  assert.deepEqual(await current(second),[]);
  await assert.rejects(rotatingReceiver.receive(await rotatedProof(),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await confirmationProjection(second),[]);
  const rotationInput={challengeId,nonce:rotation.nonce,spki:other.spki,signature:rotationProof};
  const invokeRotation=()=>execFileSync(process.execPath,["--experimental-strip-types",path.join(root,"scripts/device-possession-crypto-sql-rehearsal.mjs"),container,"consume"],
    {input:JSON.stringify(rotationInput),encoding:"utf8",timeout:30000}).trim();
  assert.equal(invokeRotation(),"COMMITTED_NEW");
  assert.equal(invokeRotation(),"COMMITTED_REPLAY");
  assert.deepEqual(await rotationState(),[{generation:"4",revoked:false,consumed:true,receipts:1}]);
  assert.deepEqual(await history(second),[...initial,rotated]);
  assert.deepEqual(await current(second),[rotated]);
  assert.deepEqual(await confirmationProjection(second),[expectedConfirmation]);
  assert.deepEqual(await confirmationProjection(first),[expectedConfirmation]);
  for(const wrong of [{request:randomUUID()},{device:randomUUID()},{driver:"wrong-owner"},{actor:randomUUID()}]){
    assert.deepEqual(await confirmationProjection(second,{request,device,driver,actor,...wrong}),[]);
  }
  console.log("TAD_ROTATION_CONFIRMATION_COMMITTED_PROJECTION_PASS");
  // Recovery approval is a separate synthetic operator decision. It does
  // not mutate current authority or authorize a live player session.
  sql(fs.readFileSync(path.join(root,"apps/api/prisma/candidates/device-recovery-approval.contract.sql"),"utf8"));
  const recoveryId=randomUUID();
  const seedRecovery=(id,previous=approved.fingerprint,target=other.fingerprint,expires=Date.now()+120000)=>
    first.$executeRaw`INSERT INTO public.fixture_device_recovery_approval
      (recovery_id,device_row_id,owner_id,actor_subject,actor_entity,previous_generation,
       previous_fingerprint,source_generation,rotation_request,target_generation,target_fingerprint,expires_at)
      VALUES (${id}::uuid,${device}::uuid,${driver},${actor}::uuid,${entity}::uuid,1,
       ${previous},3,${request}::uuid,4,${target},to_timestamp(${BigInt(expires)}::bigint/1000.0))`;
  const completeRecovery=(client,id=recoveryId,scope={actor,entity,device,driver})=>
    client.$queryRaw`SELECT public.fixture_complete_device_recovery(
      ${id}::uuid,${scope.actor}::uuid,${scope.entity}::uuid,${scope.device}::uuid,${scope.driver}) AS status`;
  const recoveryReceipts=client=>client.$queryRaw`SELECT recovery_id AS id,rotation_request AS rotation
    FROM public.fixture_device_recovery_receipt WHERE rotation_request=${request}::uuid`;
  const readRecovery=(client,id=recoveryId,scope={actor,entity,device,driver})=>
    client.$queryRaw`SELECT version,outcome,recovery_id AS "recoveryId",rotation_request AS "requestId",
      device_row_id AS "deviceRowId",owner_id AS "ownerId",previous_generation AS "previousGeneration",
      previous_fingerprint AS "previousFingerprint",source_generation AS "sourceGeneration",generation,fingerprint
      FROM public.fixture_read_device_recovery(${id}::uuid,${scope.actor}::uuid,${scope.entity}::uuid,
        ${scope.device}::uuid,${scope.driver})`;
  const projectedRecovery=[{version:"TAD-DEVICE-RECOVERY-V1",outcome:"COMMITTED_REPLAY",
    recoveryId,requestId:request,deviceRowId:device,ownerId:driver,previousGeneration:"1",
    previousFingerprint:approved.fingerprint,sourceGeneration:"3",generation:"4",fingerprint:other.fingerprint}];
  const deniedRecovery=[{status:"DENIED"}];
  const savedRecovery=[{id:recoveryId,rotation:request}];
  assert.deepEqual(await completeRecovery(second),deniedRecovery);
  assert.deepEqual(await readRecovery(second),[]);
  await seedRecovery(recoveryId);
  assert.deepEqual(await readRecovery(second),[]);
  const invalidPrior=randomUUID(),invalidTarget=randomUUID(),expiredRecovery=randomUUID(),duplicateRecovery=randomUUID();
  await seedRecovery(invalidPrior,"a".repeat(64));
  await seedRecovery(invalidTarget,approved.fingerprint,"b".repeat(64));
  await seedRecovery(expiredRecovery,approved.fingerprint,other.fingerprint,Date.now()-1000);
  await seedRecovery(duplicateRecovery);
  for(const id of [invalidPrior,invalidTarget,expiredRecovery]){
    assert.deepEqual(await completeRecovery(second,id),deniedRecovery);
  }
  for(const wrong of [{actor:randomUUID()},{entity:randomUUID()},{device:randomUUID()},{driver:"wrong-owner"}]){
    assert.deepEqual(await completeRecovery(second,recoveryId,{actor,entity,device,driver,...wrong}),deniedRecovery);
  }
  await assert.rejects(first.$transaction(async tx=>{
    await tx.$executeRaw`UPDATE public.users SET role='DRIVER' WHERE id=${entity}::uuid`;
    assert.deepEqual(await completeRecovery(tx),deniedRecovery);
    throw new Error("fixture-recovery-demotion-rollback");
  },{timeout:15000}),/fixture-recovery-demotion-rollback/);
  assert.deepEqual(await recoveryReceipts(second),[]);
  await assert.rejects(first.$transaction(async tx=>{
    assert.deepEqual(await completeRecovery(tx),[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await recoveryReceipts(tx),savedRecovery);
    assert.deepEqual(await readRecovery(second),[]);
    assert.deepEqual(await recoveryReceipts(second),[]);
    throw new Error("fixture-recovery-rollback");
  },{timeout:15000}),/fixture-recovery-rollback/);
  assert.deepEqual(await recoveryReceipts(second),[]);
  assert.deepEqual(await readRecovery(second),[]);
  const recoveryResults=await Promise.all([completeRecovery(first),completeRecovery(second)]);
  assert.deepEqual(recoveryResults.map(rows=>rows[0].status).sort(),["COMMITTED_NEW","COMMITTED_REPLAY"]);
  assert.deepEqual(await recoveryReceipts(second),savedRecovery);
  assert.deepEqual(await completeRecovery(second,duplicateRecovery),deniedRecovery);
  await assert.rejects(first.$executeRaw`UPDATE public.fixture_device_recovery_approval SET expires_at=clock_timestamp() WHERE recovery_id=${recoveryId}::uuid`);
  await assert.rejects(first.$executeRaw`DELETE FROM public.fixture_device_recovery_receipt WHERE recovery_id=${recoveryId}::uuid`);
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) AS p(privilege) WHERE has_table_privilege(r.name,'public.fixture_device_recovery_approval',p.privilege) OR has_table_privilege(r.name,'public.fixture_device_recovery_receipt',p.privilege) OR has_function_privilege(r.name,'public.fixture_complete_device_recovery(uuid,uuid,uuid,uuid,text)','EXECUTE')"),"0");
  assert.deepEqual(await rotationState(),[{generation:"4",revoked:false,consumed:true,receipts:1}]);
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:1}]);
  assert.deepEqual(await readRecovery(second),projectedRecovery);
  assert.deepEqual(await readRecovery(first),projectedRecovery);
  for(const id of [invalidPrior,invalidTarget,expiredRecovery,duplicateRecovery,randomUUID()]){
    assert.deepEqual(await readRecovery(second,id),[]);
  }
  for(const wrong of [{actor:randomUUID()},{entity:randomUUID()},{device:randomUUID()},{driver:"wrong-owner"}]){
    assert.deepEqual(await readRecovery(second,recoveryId,{actor,entity,device,driver,...wrong}),[]);
  }
  await assert.rejects(first.$transaction(async tx=>{
    await tx.$executeRaw`UPDATE public.users SET role='DRIVER' WHERE id=${entity}::uuid`;
    assert.deepEqual(await readRecovery(tx),[]);
    throw new Error("fixture-recovery-projection-demotion-rollback");
  },{timeout:15000}),/fixture-recovery-projection-demotion-rollback/);
  assert.deepEqual(await readRecovery(second),projectedRecovery);
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) WHERE has_function_privilege(r.name,'public.fixture_read_device_recovery(uuid,uuid,uuid,uuid,text)','EXECUTE')"),"0");
  assert.deepEqual(await recoveryReceipts(second),savedRecovery);
  console.log("TAD_DEVICE_RECOVERY_COMMITTED_PROJECTION_PASS");
  console.log("TAD_DEVICE_RECOVERY_APPROVAL_ATOMIC_REPLAY_PASS");

  console.log("TAD_POP_ROTATION_KEY_HISTORY_ATOMIC_PASS");
  await assert.rejects(receiver.receive(await rotatedProof(),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  await assert.rejects(rotatingReceiver.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
  await assert.rejects(rotatingReceiver.receive(await generationProof(approved,"4",rotatedBody),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  for(const invalidGeneration of ["0","04","9223372036854775808"]){
    await assert.rejects(rotatingReceiver.receive(await generationProof(other,invalidGeneration,rotatedBody),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  }
  const validRotated=await rotatedProof();
  assert.deepEqual(await rotatingReceiver.receive(validRotated,rotatedBody),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_NEW",event:rotatedEvent}]});
  assert.deepEqual(await new RotatedSignedPlaybackReceiptCandidate(first).receive(validRotated,rotatedBody),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_REPLAY",event:rotatedEvent}]});
  // The generation cannot be changed to launder an old event ID.
  const reclassifiedBody=Buffer.from(JSON.stringify([{...event,generation:"4"}]));
  assert.deepEqual(await rotatingReceiver.receive(await generationProof(other,"4",reclassifiedBody),reclassifiedBody),
    {protocol:"TAD-POP-RECEIPT-V1",receipts:[]});
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:2}]);
  console.log("TAD_POP_SIGNED_ROTATED_GENERATION_PASS");
  // Existing privileged rotation path can create a generation without proof.
  // It must not acquire a playback binding merely because authority advanced.
  const bareRequest=randomUUID(),bareHash=hash(Buffer.from(randomUUID()));
  sql(`INSERT INTO public.fixture_rotation_approval VALUES
    (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'hash',4,clock_timestamp()+interval '2 minutes')`,
    {request:bareRequest,device,driver,actor,hash:bareHash});
  // A signature verified against the old committed generation must still
  // lose admission if the lifecycle transaction commits first.
  const racingEvent={...rotatedEvent,eventId:randomUUID()};
  const racingBody=Buffer.from(JSON.stringify([racingEvent]));
  const racingProof=await generationProof(other,"4",racingBody);
  let rotationSignal,rotationRelease;
  const rotationReady=new Promise(resolve=>{rotationSignal=resolve;});
  const rotationHeld=new Promise(resolve=>{rotationRelease=resolve;});
  const bareRotation=first.$transaction(async tx=>{
    assert.deepEqual(await tx.$queryRaw`SELECT public.fixture_rotate_classified_admin(
      ${actor}::uuid,${entity}::uuid,${bareRequest}::uuid,${device}::uuid,${driver},${bareHash}) AS status`,[{status:"COMMITTED_NEW"}]);
    const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
    rotationSignal(pid);
    await rotationHeld;
  },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
  let pendingPlayback;
  try{
    const pid=await Promise.race([rotationReady,bareRotation.then(result=>{throw result.error||new Error("Premature rotation commit");})]);
    pendingPlayback=rotatingReceiver.receive(racingProof,racingBody).then(value=>({value}),error=>({error}));
    let blocked=false;
    for(let i=0;i<30;i++){
      if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FOR SHARE%' AND :'pid'::int=ANY(pg_blocking_pids(pid))",{pid})==="1"){
        blocked=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,40));
    }
    assert.ok(blocked,"Expected receipt admission blocked by rotation");
  }finally{rotationRelease();}
  assert.deepEqual(await bareRotation,{ok:true});
  assert.ok(pendingPlayback,"Missing concurrent receipt attempt");
  assert.match(String((await pendingPlayback).error?.message),/POP_RECEIPT_AUTHORITY_CHANGED/);
  assert.equal(sql("SELECT count(*) FROM public.playback_event_receipts WHERE event_id=:'id'::uuid",{id:racingEvent.eventId}),"0");
  console.log("TAD_POP_SIGNED_ROTATION_FIRST_FENCE_PASS");
  assert.deepEqual(await current(second),[]);
  assert.deepEqual(await history(second),[...initial,rotated]);
  assert.deepEqual(await consume(second),[{status:"DENIED"}]);
  await assert.rejects(rotatingReceiver.receive(await rotatedProof(),rotatedBody),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await confirmationProjection(second),[]);
  assert.deepEqual(await confirmationProjection(second,{request:bareRequest,device,driver,actor}),[]);
  console.log("TAD_ROTATION_CONFIRMATION_STALE_BARE_DENIED_PASS");
  assert.deepEqual(await completeRecovery(second),deniedRecovery);
  assert.deepEqual(await recoveryReceipts(second),savedRecovery);
  assert.deepEqual(await readRecovery(second),[]);
  console.log("TAD_DEVICE_RECOVERY_STALE_PROJECTION_DENIED_PASS");
  console.log("TAD_DEVICE_RECOVERY_STALE_AUTHORITY_DENIED_PASS");
  const bareBody=Buffer.from(JSON.stringify([{...rotatedEvent,generation:"5",eventId:randomUUID()}]));
  await assert.rejects(rotatingReceiver.receive(await generationProof(other,"5",bareBody),bareBody),/POP_SIGNED_PROOF_DENIED/);
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:2}]);
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  console.log("TAD_POP_ROTATION_KEY_UNPROVEN_GENERATION_DENIED_PASS");
  // Compete across distinct devices and writers for a fresh actual P-256 key.
  const shared=await key(),raceDevice=randomUUID(),raceApproval=randomUUID(),
    raceRequest=randomUUID(),raceChallenge=randomUUID(),raceNow=Date.now();
  const firstChallenge={approvalId:raceApproval,deviceRowId:raceDevice,authSubject:actor,
    driverId:driver,nonce:randomBytes(32).toString("base64url"),keyFingerprint:shared.fingerprint,
    issuedAtMs:raceNow,expiresAtMs:raceNow+120000};
  const rotateChallenge={challengeId:raceChallenge,deviceRowId:device,authSubject:actor,
    driverId:driver,generation:"5",nonce:randomBytes(32).toString("base64url"),keyFingerprint:shared.fingerprint,
    issuedAtMs:raceNow,expiresAtMs:raceNow+120000};
  const firstHash=hash(firstKeyChallengeBytes(firstChallenge));
  const rotateHash=hash(possessionChallengeBytes(rotateChallenge));
  sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'new_device'::uuid,'fixture-key-reservation-race',:'driver','OPERATIVO',false);
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'new_device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'first_hash',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'first_nonce',:'issued'::bigint);
INSERT INTO public.fixture_rotation_approval
VALUES (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'rotation_hash',5,to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce_hash',:'fingerprint',:'rotation_hash',to_timestamp(:'expiry'::bigint/1000.0));
COMMIT;
`,{new_device:raceDevice,driver,actor,approval:raceApproval,fingerprint:shared.fingerprint,
    first_hash:firstHash,expiry:firstChallenge.expiresAtMs,first_nonce:firstChallenge.nonce,issued:raceNow,
    request:raceRequest,device,rotation_hash:rotateHash,challenge:raceChallenge,
    nonce_hash:hash(Buffer.from(rotateChallenge.nonce,"base64url"))});
  assert.ok(verifyDeviceFirstKey(firstChallenge,shared.fingerprint,shared.spki,
    await sign(shared,firstKeyChallengeBytes(firstChallenge)),Date.now()));
  assert.ok(verifyDevicePossession(rotateChallenge,shared.fingerprint,shared.spki,
    await sign(shared,possessionChallengeBytes(rotateChallenge)),Date.now()));
  const enrollRace=client=>client.$queryRaw`SELECT public.fixture_enroll_first_key(
    ${raceApproval}::uuid,${actor}::uuid,${entity}::uuid,${raceDevice}::uuid,${driver},${shared.fingerprint},${firstHash}) AS status`;
  const rotateRace=client=>client.$queryRaw`SELECT public.fixture_consume_verified_possession(
    ${raceChallenge}::uuid,${raceRequest}::uuid,${actor}::uuid,${entity}::uuid,
    ${device}::uuid,${driver},${rotateHash},${shared.fingerprint},${rotateHash}) AS status`;
  const reservation=client=>client.$queryRaw`SELECT device_row_id AS device FROM public.fixture_playback_key_reservation WHERE key_fingerprint=${shared.fingerprint}`;
  const raceState=()=>second.$queryRaw`SELECT
    (SELECT count(*)::int FROM public.device_credential_authority WHERE device_row_id=${raceDevice}::uuid) AS authority,
    (SELECT count(*)::int FROM public.fixture_first_key_receipt WHERE device_row_id=${raceDevice}::uuid) AS receipts,
    (SELECT generation::text FROM public.device_credential_authority WHERE device_row_id=${device}::uuid) AS generation,
    (SELECT consumed_at IS NOT NULL FROM public.fixture_possession_challenge WHERE challenge_id=${raceChallenge}::uuid) AS consumed,
    (SELECT count(*)::int FROM public.fixture_rotation_receipt WHERE request_id=${raceRequest}::uuid) AS rotations`;
  const raceBefore=[{authority:0,receipts:0,generation:"5",consumed:false,rotations:0}];
  assert.deepEqual(await raceState(),raceBefore);
  assert.deepEqual(await reservation(second),[]);
  // A reservation and receipt may be visible inside the transaction, but
  // must disappear together after rollback.
  await assert.rejects(first.$transaction(async tx=>{
    assert.deepEqual(await enrollRace(tx),[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await reservation(tx),[{device:raceDevice}]);
    assert.deepEqual(await reservation(second),[]);
    assert.deepEqual(await raceState(),raceBefore);
    throw new Error("fixture-key-reservation-rollback");
  },{timeout:15000}),/fixture-key-reservation-rollback/);
  assert.deepEqual(await reservation(second),[]);
  assert.deepEqual(await raceState(),raceBefore);
  let markReady,release;
  const ready=new Promise(resolve=>{markReady=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const winner=first.$transaction(async tx=>{
    assert.deepEqual(await rotateRace(tx),[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await reservation(tx),[{device}]);
    markReady();
    await gate;
  },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
  let loser;
  try{
    await Promise.race([ready,winner.then(result=>{throw result.error||new Error("Premature rotation commit");})]);
    loser=enrollRace(second).then(value=>({value}),error=>({error}));
    let locked=false;
    for(let i=0;i<60;i++){
      if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%fixture_enroll_first_key%'")==="1"){
        locked=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.ok(locked,"Expected cross-device reservation contention");
    // Use independent psql, not the blocked Prisma client, for visibility.
    assert.equal(sql("SELECT count(*) FROM public.fixture_playback_key_reservation WHERE key_fingerprint=:'fp'",{fp:shared.fingerprint}),"0");
  }finally{release();}
  assert.deepEqual(await winner,{ok:true});
  assert.ok(loser,"Enrollment contender missing");
  const rejected=await loser;
  // Prisma can omit custom PostgreSQL messages (P2010, meta.code 23505).
  // Require the structured SQLSTATE, not a generic rejected Promise.
  const uniqueViolation=error=>error?.code==="P2010"&&String(error.meta?.code)==="23505";
  assert.ok(uniqueViolation(rejected.error),"Expected Prisma P2010 with SQLSTATE 23505");
  assert.deepEqual(await raceState(),[{authority:0,receipts:0,generation:"6",consumed:true,rotations:1}]);
  assert.deepEqual(await reservation(second),[{device}]);
  assert.deepEqual(await rotateRace(second),[{status:"COMMITTED_REPLAY"}]);
  await assert.rejects(enrollRace(second),uniqueViolation);
  // Independently verify the exact server-side reason on the same losing
  // enrollment. psql does not discard PostgreSQL's MESSAGE_TEXT.
  assert.throws(()=>sql(`
\\set VERBOSITY verbose
SELECT public.fixture_enroll_first_key(
  :'approval'::uuid,:'actor'::uuid,:'entity'::uuid,:'device'::uuid,
  :'driver',:'fingerprint',:'transcript');
`,{approval:raceApproval,actor,entity,device:raceDevice,driver,
    fingerprint:shared.fingerprint,transcript:firstHash}),
    error=>error?.status===3&&/ERROR:\s+23505:\s+PLAYBACK_KEY_ALREADY_RESERVED/.test(String(error.stderr)));
  console.log("TAD_POP_KEY_RESERVATION_SQLSTATE_AND_REASON_PASS");
  assert.deepEqual(await raceState(),[{authority:0,receipts:0,generation:"6",consumed:true,rotations:1}]);
  await assert.rejects(first.$executeRaw`UPDATE public.fixture_playback_key_reservation SET device_row_id=${raceDevice}::uuid WHERE key_fingerprint=${shared.fingerprint}`);
  await assert.rejects(first.$executeRaw`DELETE FROM public.fixture_playback_key_reservation WHERE key_fingerprint=${shared.fingerprint}`);
  await assert.rejects(first.$executeRaw`TRUNCATE public.fixture_playback_key_reservation`);
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) WHERE has_table_privilege(r.name,'public.fixture_playback_key_reservation','INSERT') OR has_table_privilege(r.name,'public.fixture_playback_key_reservation','UPDATE') OR has_table_privilege(r.name,'public.fixture_playback_key_reservation','DELETE') OR has_function_privilege(r.name,'public.fixture_reserve_playback_key(text,uuid)','EXECUTE')"),"0");
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  console.log("TAD_POP_KEY_RESERVATION_CROSS_DEVICE_ATOMIC_PASS");
  // Reverse ordering, then transfer after an uncommitted reservation rolls
  // back. Every scenario uses a distinct key, device and approved challenge.
  async function enrollmentFirstRace(rollbackFirst){
    const material=await key(),newDevice=randomUUID(),newApproval=randomUUID(),
      newRequest=randomUUID(),newChallenge=randomUUID(),now=Date.now();
    const enrollChallenge={approvalId:newApproval,deviceRowId:newDevice,authSubject:actor,
      driverId:driver,nonce:randomBytes(32).toString("base64url"),keyFingerprint:material.fingerprint,
      issuedAtMs:now,expiresAtMs:now+120000};
    const turnChallenge={challengeId:newChallenge,deviceRowId:device,authSubject:actor,
      driverId:driver,generation:"6",nonce:randomBytes(32).toString("base64url"),keyFingerprint:material.fingerprint,
      issuedAtMs:now,expiresAtMs:now+120000};
    const enrollHash=hash(firstKeyChallengeBytes(enrollChallenge));
    const turnHash=hash(possessionChallengeBytes(turnChallenge));
    sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'new_device'::uuid,:'hardware',:'driver','OPERATIVO',false);
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'new_device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'enroll_hash',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
INSERT INTO public.fixture_rotation_approval
VALUES (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'turn_hash',6,to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce_hash',:'fingerprint',:'turn_hash',to_timestamp(:'expiry'::bigint/1000.0));
COMMIT;
`,{new_device:newDevice,hardware:"fixture-reservation-reverse-"+newDevice,driver,actor,
      approval:newApproval,fingerprint:material.fingerprint,enroll_hash:enrollHash,
      expiry:enrollChallenge.expiresAtMs,nonce:enrollChallenge.nonce,issued:now,
      request:newRequest,device,turn_hash:turnHash,challenge:newChallenge,
      nonce_hash:hash(Buffer.from(turnChallenge.nonce,"base64url"))});
    assert.ok(verifyDeviceFirstKey(enrollChallenge,material.fingerprint,material.spki,
      await sign(material,firstKeyChallengeBytes(enrollChallenge)),Date.now()));
    assert.ok(verifyDevicePossession(turnChallenge,material.fingerprint,material.spki,
      await sign(material,possessionChallengeBytes(turnChallenge)),Date.now()));
    const enroll=client=>client.$queryRaw`SELECT public.fixture_enroll_first_key(
      ${newApproval}::uuid,${actor}::uuid,${entity}::uuid,${newDevice}::uuid,${driver},${material.fingerprint},${enrollHash}) AS status`;
    const rotate=client=>client.$queryRaw`SELECT public.fixture_consume_verified_possession(
      ${newChallenge}::uuid,${newRequest}::uuid,${actor}::uuid,${entity}::uuid,
      ${device}::uuid,${driver},${turnHash},${material.fingerprint},${turnHash}) AS status`;
    const owner=client=>client.$queryRaw`SELECT device_row_id AS device FROM public.fixture_playback_key_reservation
      WHERE key_fingerprint=${material.fingerprint}`;
    const state=()=>second.$queryRaw`SELECT
      (SELECT count(*)::int FROM public.device_credential_authority WHERE device_row_id=${newDevice}::uuid) AS authority,
      (SELECT count(*)::int FROM public.fixture_first_key_receipt WHERE device_row_id=${newDevice}::uuid) AS receipts,
      (SELECT generation::text FROM public.device_credential_authority WHERE device_row_id=${device}::uuid) AS generation,
      (SELECT consumed_at IS NOT NULL FROM public.fixture_possession_challenge WHERE challenge_id=${newChallenge}::uuid) AS consumed,
      (SELECT count(*)::int FROM public.fixture_rotation_receipt WHERE request_id=${newRequest}::uuid) AS rotations`;
    assert.deepEqual(await state(),[{authority:0,receipts:0,generation:"6",consumed:false,rotations:0}]);
    assert.deepEqual(await owner(second),[]);
    let readySignal,unblock;
    const ready=new Promise(resolve=>{readySignal=resolve;});
    const hold=new Promise(resolve=>{unblock=resolve;});
    const holder=first.$transaction(async tx=>{
      assert.deepEqual(await enroll(tx),[{status:"COMMITTED_NEW"}]);
      assert.deepEqual(await owner(tx),[{device:newDevice}]);
      const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
      readySignal(pid);
      await hold;
      if(rollbackFirst)throw new Error("fixture-first-holder-rollback");
    },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
    let contender,observed=false;
    try{
      const pid=await Promise.race([ready,holder.then(result=>{throw result.error||new Error("Premature holder commit");})]);
      contender=rotate(second).then(value=>({value}),error=>({error}));
      for(let i=0;i<60;i++){
        if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%fixture_consume_verified_possession%' AND :'pid'::int=ANY(pg_blocking_pids(pid))",{pid})==="1"){
          observed=true;break;
        }
        await new Promise(resolve=>setTimeout(resolve,75));
      }
      assert.ok(observed,"Expected rotation blocked by the actual enrollment holder");
      assert.equal(sql("SELECT count(*) FROM public.fixture_playback_key_reservation WHERE key_fingerprint=:'fp'",{fp:material.fingerprint}),"0");
    }finally{unblock();}
    const held=await holder;
    assert.ok(contender,"Rotation contender missing");
    const result=await contender;
    if(rollbackFirst){
      assert.equal(held.error?.message,"fixture-first-holder-rollback");
      assert.deepEqual(result,{value:[{status:"COMMITTED_NEW"}]});
      assert.deepEqual(await state(),[{authority:0,receipts:0,generation:"7",consumed:true,rotations:1}]);
      assert.deepEqual(await owner(second),[{device}]);
      assert.deepEqual(await rotate(second),[{status:"COMMITTED_REPLAY"}]);
      await assert.rejects(enroll(second),uniqueViolation);
      assert.deepEqual(await state(),[{authority:0,receipts:0,generation:"7",consumed:true,rotations:1}]);
      console.log("TAD_POP_KEY_RESERVATION_HOLDER_ROLLBACK_PASS");
    }else{
      assert.deepEqual(held,{ok:true});
      assert.ok(uniqueViolation(result.error),"Expected rotation conflict SQLSTATE 23505");
      assert.deepEqual(await state(),[{authority:1,receipts:1,generation:"6",consumed:false,rotations:0}]);
      assert.deepEqual(await owner(second),[{device:newDevice}]);
      assert.deepEqual(await enroll(second),[{status:"COMMITTED_REPLAY"}]);
      await assert.rejects(rotate(second),uniqueViolation);
      assert.deepEqual(await state(),[{authority:1,receipts:1,generation:"6",consumed:false,rotations:0}]);
      // Revoking the winner must not allow the losing device to acquire
      // the historically reserved fingerprint.
      sql("UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=:'id'::uuid; UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=:'id'::uuid;",{id:newDevice});
      assert.deepEqual(await owner(second),[{device:newDevice}]);
      await assert.rejects(rotate(second),uniqueViolation);
      assert.deepEqual(await state(),[{authority:1,receipts:1,generation:"6",consumed:false,rotations:0}]);
      console.log("TAD_POP_KEY_RESERVATION_REVERSE_ORDER_PASS");
    }
    assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  }
  await enrollmentFirstRace(false);
  await enrollmentFirstRace(true);
  // All following challenges target the same current generation. No test
  // may advance authority. Use the real immutable material table from #1111.
  const expiryKey=await key();
  function challengeFor(lifetime){
    const now=Date.now();
    return {request:randomUUID(),challengeId:randomUUID(),deviceRowId:device,authSubject:actor,
      driverId:driver,generation:"7",nonce:randomBytes(32).toString("base64url"),
      keyFingerprint:expiryKey.fingerprint,issuedAtMs:now,expiresAtMs:now+lifetime};
  }
  async function issueApproval(c){
    const transcript=hash(possessionChallengeBytes(c));
    await first.$executeRaw`INSERT INTO public.fixture_rotation_approval VALUES (
      ${c.request}::uuid,${device}::uuid,${driver},${actor},${transcript},7,
      to_timestamp(${BigInt(c.issuedAtMs+120000)}::bigint/1000.0))`;
    return transcript;
  }
  async function issueMaterial(tx,c,transcript){
    await tx.$executeRaw`INSERT INTO public.fixture_possession_challenge
      (challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
      VALUES (${c.challengeId}::uuid,${c.request}::uuid,${hash(Buffer.from(c.nonce,"base64url"))},
      ${c.keyFingerprint},${transcript},to_timestamp(${BigInt(c.expiresAtMs)}::bigint/1000.0))`;
    await tx.$executeRaw`INSERT INTO public.fixture_rotation_challenge_material
      (challenge_id,nonce,issued_at_ms) VALUES (${c.challengeId}::uuid,${c.nonce},${BigInt(c.issuedAtMs)})`;
  }
  const issueState=(c,client=second)=>client.$queryRaw`SELECT
    (SELECT count(*)::int FROM public.fixture_possession_challenge WHERE request_id=${c.request}::uuid) AS challenges,
    (SELECT count(*)::int FROM public.fixture_rotation_challenge_material m JOIN public.fixture_possession_challenge p USING(challenge_id) WHERE p.request_id=${c.request}::uuid) AS materials,
    (SELECT count(*)::int FROM public.fixture_rotation_receipt WHERE request_id=${c.request}::uuid) AS receipts`;
  const duplicate=challengeFor(120000),duplicateHash=await issueApproval(duplicate);
  // First force rollback of the pair, then contend for the identical
  // request, challenge and nonce across independently committed transactions.
  await assert.rejects(first.$transaction(async tx=>{
    await issueMaterial(tx,duplicate,duplicateHash);
    assert.deepEqual(await issueState(duplicate,tx),[{challenges:1,materials:1,receipts:0}]);
    assert.deepEqual(await issueState(duplicate),[{challenges:0,materials:0,receipts:0}]);
    throw new Error("fixture-challenge-issuance-rollback");
  },{timeout:15000}),/fixture-challenge-issuance-rollback/);
  assert.deepEqual(await issueState(duplicate),[{challenges:0,materials:0,receipts:0}]);
  let issuedReady,issueRelease;
  const issueReady=new Promise(resolve=>{issuedReady=resolve;});
  const issueHold=new Promise(resolve=>{issueRelease=resolve;});
  const issuing=first.$transaction(async tx=>{
    await issueMaterial(tx,duplicate,duplicateHash);
    const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
    issuedReady(pid);
    await issueHold;
  },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
  let duplicateAttempt;
  try{
    const pid=await Promise.race([issueReady,issuing.then(result=>{throw result.error||new Error("Premature issuance commit");})]);
    duplicateAttempt=second.$transaction(tx=>issueMaterial(tx,duplicate,duplicateHash),
      {timeout:15000}).then(()=>({ok:true}),error=>({error}));
    let blocked=false;
    for(let i=0;i<60;i++){
      if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%INSERT INTO public.fixture_possession_challenge%' AND :'pid'::int=ANY(pg_blocking_pids(pid))",{pid})==="1"){
        blocked=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.ok(blocked,"Expected duplicate issuance blocked on holder");
    assert.equal(sql("SELECT count(*) FROM public.fixture_rotation_challenge_material WHERE challenge_id=:'id'::uuid",{id:duplicate.challengeId}),"0");
  }finally{issueRelease();}
  assert.deepEqual(await issuing,{ok:true});
  assert.ok(duplicateAttempt,"Duplicate issuer missing");
  assert.ok(uniqueViolation((await duplicateAttempt).error),"Expected duplicate challenge SQLSTATE 23505");
  assert.deepEqual(await issueState(duplicate),[{challenges:1,materials:1,receipts:0}]);
  console.log("TAD_DEVICE_ROTATION_CHALLENGE_ISSUANCE_ATOMIC_PASS");
  // The approval deliberately outlives the challenge. Hold the device row
  // so consume first acquires the challenge and then waits on the device.
  // Observe the actual blocker before expiry, release only after DB expiry.
  const expiring=challengeFor(8000),expiryHash=await issueApproval(expiring);
  await first.$transaction(tx=>issueMaterial(tx,expiring,expiryHash),{timeout:15000});
  const signature=await sign(expiryKey,possessionChallengeBytes(expiring));
  assert.ok(verifyDevicePossession(expiring,expiryKey.fingerprint,expiryKey.spki,signature,expiring.expiresAtMs-1));
  assert.equal(verifyDevicePossession(expiring,expiryKey.fingerprint,expiryKey.spki,signature,expiring.expiresAtMs),false);
  assert.ok(verifyDevicePossession(expiring,expiryKey.fingerprint,expiryKey.spki,signature,Date.now()));
  const authorityBefore=await second.$queryRaw`SELECT generation::text AS generation,revoked_at IS NOT NULL AS revoked,
    driver_id AS driver,updated_at::text AS updated FROM public.device_credential_authority WHERE device_row_id=${device}::uuid`;
  assert.equal(authorityBefore[0].generation,"7");
  const consumeExpiring=client=>client.$queryRaw`SELECT public.fixture_consume_verified_possession(
    ${expiring.challengeId}::uuid,${expiring.request}::uuid,${actor}::uuid,${entity}::uuid,
    ${device}::uuid,${driver},${expiryHash},${expiryKey.fingerprint},${expiryHash}) AS status`;
  let lockReady,lockRelease;
  const deviceReady=new Promise(resolve=>{lockReady=resolve;});
  const deviceHold=new Promise(resolve=>{lockRelease=resolve;});
  const holding=first.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM public.devices WHERE id=${device}::uuid FOR UPDATE`;
    const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
    lockReady(pid);
    await deviceHold;
  },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
  let expiringAttempt;
  try{
    const pid=await Promise.race([deviceReady,holding.then(result=>{throw result.error||new Error("Premature device unlock");})]);
    expiringAttempt=consumeExpiring(second).then(value=>({value}),error=>({error}));
    let blocked=false;
    for(let i=0;i<60;i++){
      if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%fixture_consume_verified_possession%' AND :'pid'::int=ANY(pg_blocking_pids(pid))",{pid})==="1"){
        blocked=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.ok(blocked,"Expected verified consume blocked by device lock");
    assert.equal(sql("SELECT (expires_at>clock_timestamp())::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:expiring.challengeId}),"true");
    let expired=false;
    for(let i=0;i<120;i++){
      if(sql("SELECT (expires_at<=clock_timestamp())::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:expiring.challengeId})==="true"){
        expired=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(expired,"Expected database-clock expiration while blocked");
  }finally{lockRelease();}
  assert.deepEqual(await holding,{ok:true});
  assert.ok(expiringAttempt,"Expiring rotation missing");
  const expiredResult=await expiringAttempt;
  assert.equal(expiredResult.error?.code,"P2010");
  assert.equal(String(expiredResult.error?.meta?.code),"23514");
  assert.deepEqual(await consumeExpiring(second),[{status:"DENIED"}]);
  assert.deepEqual(await issueState(expiring),[{challenges:1,materials:1,receipts:0}]);
  assert.deepEqual(await second.$queryRaw`SELECT generation::text AS generation,revoked_at IS NOT NULL AS revoked,
    driver_id AS driver,updated_at::text AS updated FROM public.device_credential_authority WHERE device_row_id=${device}::uuid`,authorityBefore);
  assert.equal(sql("SELECT (consumed_at IS NULL)::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:expiring.challengeId}),"true");
  assert.equal(sql("SELECT count(*) FROM public.fixture_playback_key_reservation WHERE key_fingerprint=:'fp'",{fp:expiryKey.fingerprint}),"0");
  const expiredInput={challengeId:expiring.challengeId,nonce:expiring.nonce,spki:expiryKey.spki,signature};
  assert.equal(execFileSync(process.execPath,["--experimental-strip-types",path.join(root,"scripts/device-possession-crypto-sql-rehearsal.mjs"),container,"consume"],
    {input:JSON.stringify(expiredInput),encoding:"utf8",timeout:30000}).trim(),"DENIED");
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  console.log("TAD_DEVICE_ROTATION_CHALLENGE_EXPIRY_LOCK_ROLLBACK_PASS");
  assert.deepEqual(await snapshot(),[{authority:1,receipts:1,playback:2}]);
  // The later synthetic writers have no durable material; the stricter
  // receiver must not silently accept them.
  assert.equal(sql("SELECT count(*) FROM public.fixture_playback_signed_current_key WHERE device_row_id=:'id'::uuid",{id:device}),"0");
  assert.equal(sql("SELECT count(*) FROM (VALUES ('anon'),('authenticated'),('service_role'),('fixture_device_writer'),('fixture_fence_executor')) AS r(name) WHERE has_table_privilege(r.name,'public.fixture_playback_signed_current_key','SELECT')"),"0");
  console.log("TAD_POP_SIGNED_ROTATED_GENERATION_CONTRACT_PASS");
  // Regression: expiry after the consume writer's last clock check but
  // before the unique reservation finishes. The competing enrollment
  // holds a provisional reservation on a distinct device and rolls back.
  const holderDevice=randomUUID(),holderApproval=randomUUID(),holderNow=Date.now();
  const holderChallenge={approvalId:holderApproval,deviceRowId:holderDevice,authSubject:actor,
    driverId:driver,nonce:randomBytes(32).toString("base64url"),keyFingerprint:expiryKey.fingerprint,
    issuedAtMs:holderNow,expiresAtMs:holderNow+120000};
  const holderHash=hash(firstKeyChallengeBytes(holderChallenge));
  sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'device'::uuid,:'hardware',:'driver','OPERATIVO',false);
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{device:holderDevice,hardware:"fixture-reservation-expiry-"+holderDevice,driver,actor,
    approval:holderApproval,fingerprint:expiryKey.fingerprint,transcript:holderHash,
    expiry:holderChallenge.expiresAtMs,nonce:holderChallenge.nonce,issued:holderNow});
  assert.ok(verifyDeviceFirstKey(holderChallenge,expiryKey.fingerprint,expiryKey.spki,
    await sign(expiryKey,firstKeyChallengeBytes(holderChallenge)),Date.now()));
  const late=challengeFor(8000),lateHash=await issueApproval(late);
  await first.$transaction(tx=>issueMaterial(tx,late,lateHash),{timeout:15000});
  const lateSig=await sign(expiryKey,possessionChallengeBytes(late));
  assert.ok(verifyDevicePossession(late,expiryKey.fingerprint,expiryKey.spki,lateSig,Date.now()));
  const reserveBefore=await second.$queryRaw`SELECT generation::text AS generation,revoked_at IS NOT NULL AS revoked,
    driver_id AS driver,updated_at::text AS updated FROM public.device_credential_authority WHERE device_row_id=${device}::uuid`;
  assert.equal(reserveBefore[0].generation,"7");
  let reserveSignal,reserveRelease;
  const reserveReady=new Promise(resolve=>{reserveSignal=resolve;});
  const reserveHold=new Promise(resolve=>{reserveRelease=resolve;});
  const provisional=first.$transaction(async tx=>{
    assert.deepEqual(await tx.$queryRaw`SELECT public.fixture_enroll_first_key(
      ${holderApproval}::uuid,${actor}::uuid,${entity}::uuid,${holderDevice}::uuid,${driver},
      ${expiryKey.fingerprint},${holderHash}) AS status`,[{status:"COMMITTED_NEW"}]);
    assert.deepEqual(await tx.$queryRaw`SELECT device_row_id AS device FROM public.fixture_playback_key_reservation
      WHERE key_fingerprint=${expiryKey.fingerprint}`,[{device:holderDevice}]);
    const [{pid}]=await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
    reserveSignal(pid);
    await reserveHold;
    throw new Error("fixture-provisional-reservation-rollback");
  },{timeout:20000}).then(()=>({ok:true}),error=>({error}));
  const consumeLate=client=>client.$queryRaw`SELECT public.fixture_consume_verified_possession(
    ${late.challengeId}::uuid,${late.request}::uuid,${actor}::uuid,${entity}::uuid,
    ${device}::uuid,${driver},${lateHash},${expiryKey.fingerprint},${lateHash}) AS status`;
  let lateAttempt;
  try{
    const pid=await Promise.race([reserveReady,provisional.then(result=>{throw result.error||new Error("Premature reservation release");})]);
    lateAttempt=consumeLate(second).then(value=>({value}),error=>({error}));
    let blocked=false;
    for(let i=0;i<60;i++){
      if(sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%fixture_consume_verified_possession%' AND :'pid'::int=ANY(pg_blocking_pids(pid))",{pid})==="1"){
        blocked=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,75));
    }
    assert.ok(blocked,"Expected late rotation blocked by the distinct-device reservation");
    assert.equal(sql("SELECT (expires_at>clock_timestamp())::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:late.challengeId}),"true");
    assert.equal(sql("SELECT count(*) FROM public.fixture_playback_key_reservation WHERE key_fingerprint=:'fp'",{fp:expiryKey.fingerprint}),"0");
    let expired=false;
    for(let i=0;i<120;i++){
      if(sql("SELECT (expires_at<=clock_timestamp())::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:late.challengeId})==="true"){
        expired=true;break;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.ok(expired,"Expected expiry before releasing the provisional reservation");
    console.log("TAD_DEVICE_ROTATION_RESERVATION_EXPIRY_BLOCK_OBSERVED");
  }finally{reserveRelease();}
  assert.equal((await provisional).error?.message,"fixture-provisional-reservation-rollback");
  assert.ok(lateAttempt,"Missing late rotation attempt");
  const lateResult=await lateAttempt;
  const lateState=await issueState(late);
  const lateAuthority=await second.$queryRaw`SELECT generation::text AS generation,revoked_at IS NOT NULL AS revoked,
    driver_id AS driver,updated_at::text AS updated FROM public.device_credential_authority WHERE device_row_id=${device}::uuid`;
  const lateReservations=Number(sql("SELECT count(*) FROM public.fixture_playback_key_reservation WHERE key_fingerprint=:'fp'",{fp:expiryKey.fingerprint}));
  const lateConsumed=sql("SELECT (consumed_at IS NOT NULL)::text FROM public.fixture_possession_challenge WHERE challenge_id=:'id'::uuid",{id:late.challengeId})==="true";
  // Log bounded synthetic state, never key or nonce. These assertions must
  // fail on a late commit, even if the receipt timestamp predates expiry.
  console.log("TAD_DEVICE_ROTATION_RESERVATION_EXPIRY_OBSERVED "+JSON.stringify({
    status:lateResult.value?.[0]?.status||null,sqlstate:lateResult.error?.meta?.code||null,
    generationChanged:lateAuthority[0].generation!==reserveBefore[0].generation,
    receipts:lateState[0].receipts,reservations:lateReservations,consumed:lateConsumed
  }));
  assert.equal(lateResult.error?.code,"P2010","Expired rotation must fail after reservation wait");
  assert.equal(String(lateResult.error?.meta?.code),"23514");
  assert.deepEqual(lateAuthority,reserveBefore);
  assert.deepEqual(lateState,[{challenges:1,materials:1,receipts:0}]);
  assert.equal(lateReservations,0);
  assert.equal(lateConsumed,false);
  assert.deepEqual(await consumeLate(second),[{status:"DENIED"}]);
  assert.equal(sql("SELECT count(*) FROM public.device_credential_authority WHERE device_row_id=:'id'::uuid",{id:holderDevice}),"0");
  assert.equal(sql("SELECT count(*) FROM public.fixture_first_key_receipt WHERE device_row_id=:'id'::uuid",{id:holderDevice}),"0");
  assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
  console.log("TAD_DEVICE_ROTATION_RESERVATION_EXPIRY_ROLLBACK_PASS");

  // Exercise each provenance denial against real first-key enrollment and
  // committed proof-bound rotation on a separate synthetic device. Do not
  // remove evidence or disable the immutable-history triggers.
  async function recoveryProvenanceDenial(kind){
    const d=randomUUID(),enrollmentId=randomUUID(),rotationId=randomUUID(),
      proofId=randomUUID(),recovery=randomUUID(),oldKey=await key(),newKey=await key();
    const hardware="fixture-recovery-"+kind+"-"+d;
    const now=Date.now();
    const firstProof={approvalId:enrollmentId,deviceRowId:d,authSubject:actor,
      driverId:driver,nonce:randomBytes(32).toString("base64url"),keyFingerprint:oldKey.fingerprint,
      issuedAtMs:now,expiresAtMs:now+120000};
    const firstTranscript=hash(firstKeyChallengeBytes(firstProof));
    sql(`
BEGIN;
INSERT INTO public.devices(id,device_id,driver_id_text_217,status_enum_217,is_online)
VALUES (:'device'::uuid,:'hardware',:'driver','OPERATIVO',false);
INSERT INTO public.fixture_first_key_approval
VALUES (:'approval'::uuid,:'device'::uuid,:'driver',:'actor'::uuid,:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0),NULL);
INSERT INTO public.fixture_first_key_material VALUES (:'approval'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{device:d,hardware,driver,actor,approval:enrollmentId,fingerprint:oldKey.fingerprint,
      transcript:firstTranscript,expiry:firstProof.expiresAtMs,nonce:firstProof.nonce,issued:now});
    assert.equal(invoke({approvalId:enrollmentId,nonce:firstProof.nonce,spki:oldKey.spki,
      signature:await sign(oldKey,firstKeyChallengeBytes(firstProof))}),"COMMITTED_NEW");
    if(kind==="missing"){
      // A direct privileged fixture writer advances authority without a
      // lifecycle evidence row, modeling an uncovered historical writer.
      assert.equal(await first.$executeRaw`UPDATE public.device_credential_authority
        SET generation=generation+1,revoked_at=clock_timestamp(),updated_at=clock_timestamp()
        WHERE device_row_id=${d}::uuid AND generation=1`,1);
      await first.$executeRaw`UPDATE public.devices SET status_enum_217='BLOQUEADO' WHERE id=${d}::uuid`;
      await first.$executeRaw`UPDATE public.devices SET status_enum_217='OPERATIVO' WHERE id=${d}::uuid`;
    }else if(kind==="owner"){
      await first.$executeRaw`UPDATE public.devices SET driver_id_text_217='fixture-driver-b' WHERE id=${d}::uuid`;
      await first.$executeRaw`UPDATE public.devices SET driver_id_text_217=${driver} WHERE id=${d}::uuid`;
    }else{
      assert.equal(kind,"hardware");
      await first.$executeRaw`UPDATE public.devices SET device_id=${hardware+"-replacement"} WHERE id=${d}::uuid`;
      await first.$executeRaw`UPDATE public.devices SET device_id=${hardware} WHERE id=${d}::uuid`;
    }
    const source=kind==="missing"?"4":"3",target=(BigInt(source)+1n).toString();
    const evidence=await second.$queryRaw`SELECT generation::text AS generation,
      previous_owner AS "previousOwner",next_owner AS "nextOwner",hardware_changed AS "hardwareChanged"
      FROM public.fixture_device_lifecycle_revocation WHERE device_row_id=${d}::uuid ORDER BY generation::bigint`;
    if(kind==="missing"){
      assert.deepEqual(evidence,["3","4"].map(generation=>({generation,previousOwner:driver,nextOwner:driver,hardwareChanged:false})));
    }else if(kind==="owner"){
      assert.deepEqual(evidence,[
        {generation:"2",previousOwner:driver,nextOwner:"fixture-driver-b",hardwareChanged:false},
        {generation:"3",previousOwner:"fixture-driver-b",nextOwner:driver,hardwareChanged:false}]);
    }else{
      assert.deepEqual(evidence,["2","3"].map(generation=>({generation,previousOwner:driver,nextOwner:driver,hardwareChanged:true})));
    }
    const stamp=Date.now();
    const rotationProofFields={challengeId:proofId,deviceRowId:d,authSubject:actor,driverId:driver,
      generation:source,nonce:randomBytes(32).toString("base64url"),keyFingerprint:newKey.fingerprint,
      issuedAtMs:stamp,expiresAtMs:stamp+120000};
    const rotationTranscript=hash(possessionChallengeBytes(rotationProofFields));
    sql(`
BEGIN;
INSERT INTO public.fixture_rotation_approval
VALUES (:'request'::uuid,:'device'::uuid,:'driver',:'actor',:'transcript',:'source'::bigint,to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_possession_challenge(challenge_id,request_id,nonce_hash,key_fingerprint,transcript_hash,expires_at)
VALUES (:'challenge'::uuid,:'request'::uuid,:'nonce_hash',:'fingerprint',:'transcript',to_timestamp(:'expiry'::bigint/1000.0));
INSERT INTO public.fixture_rotation_challenge_material(challenge_id,nonce,issued_at_ms)
VALUES (:'challenge'::uuid,:'nonce',:'issued'::bigint);
COMMIT;
`,{request:rotationId,device:d,driver,actor,transcript:rotationTranscript,source,
      expiry:rotationProofFields.expiresAtMs,challenge:proofId,
      nonce_hash:hash(Buffer.from(rotationProofFields.nonce,"base64url")),fingerprint:newKey.fingerprint,
      nonce:rotationProofFields.nonce,issued:stamp});
    const signedRotation={challengeId:proofId,nonce:rotationProofFields.nonce,spki:newKey.spki,
      signature:await sign(newKey,possessionChallengeBytes(rotationProofFields))};
    assert.equal(execFileSync(process.execPath,["--experimental-strip-types",
      path.join(root,"scripts/device-possession-crypto-sql-rehearsal.mjs"),container,"consume"],
      {input:JSON.stringify(signedRotation),encoding:"utf8",timeout:30000}).trim(),"COMMITTED_NEW");
    // Prove that all non-provenance prerequisites really hold.
    assert.deepEqual(await confirmationProjection(second,{request:rotationId,device:d,driver,actor}),[{
      version:"TAD-ROTATION-CONFIRMATION-V1",outcome:"COMMITTED_REPLAY",requestId:rotationId,
      deviceRowId:d,ownerId:driver,sourceGeneration:source,generation:target,fingerprint:newKey.fingerprint}]);
    assert.deepEqual(await second.$queryRaw`SELECT generation::text AS generation,key_fingerprint AS fingerprint
      FROM public.fixture_playback_verified_key_history WHERE device_row_id=${d}::uuid ORDER BY generation::bigint`,
      [{generation:"1",fingerprint:oldKey.fingerprint},{generation:target,fingerprint:newKey.fingerprint}]);
    await first.$executeRaw`INSERT INTO public.fixture_device_recovery_approval
      (recovery_id,device_row_id,owner_id,actor_subject,actor_entity,previous_generation,
       previous_fingerprint,source_generation,rotation_request,target_generation,target_fingerprint,expires_at)
      VALUES (${recovery}::uuid,${d}::uuid,${driver},${actor}::uuid,${entity}::uuid,1,${oldKey.fingerprint},
       ${BigInt(source)}::bigint,${rotationId}::uuid,${BigInt(target)}::bigint,${newKey.fingerprint},clock_timestamp()+interval '2 minutes')`;
    const beforeAuthority=await second.$queryRaw`SELECT generation::text AS generation,
      revoked_at IS NOT NULL AS revoked,driver_id AS driver FROM public.device_credential_authority WHERE device_row_id=${d}::uuid`;
    assert.deepEqual(beforeAuthority,[{generation:target,revoked:false,driver}]);
    for(let retry=0;retry<2;retry++){
      assert.deepEqual(await completeRecovery(second,recovery,{actor,entity,device:d,driver}),deniedRecovery);
    }
    assert.deepEqual(await readRecovery(second,recovery,{actor,entity,device:d,driver}),[]);
    assert.deepEqual(await second.$queryRaw`SELECT recovery_id FROM public.fixture_device_recovery_receipt
      WHERE rotation_request=${rotationId}::uuid`,[]);
    assert.deepEqual(await second.$queryRaw`SELECT generation::text AS generation,
      revoked_at IS NOT NULL AS revoked,driver_id AS driver FROM public.device_credential_authority WHERE device_row_id=${d}::uuid`,beforeAuthority);
    assert.equal(sql("SELECT count(*) FROM public.playback_event_receipts WHERE device_row_id=:'id'::uuid",{id:d}),"0");
    assert.equal(sql("SELECT count(*) FROM public.playback_events"),"0");
    console.log("TAD_DEVICE_RECOVERY_PROVENANCE_"+kind.toUpperCase()+"_DENIED_PASS");
  }
  for(const kind of ["missing","owner","hardware"])await recoveryProvenanceDenial(kind);
  await require("./pop-recovered-http-bridge.cjs")({first,second,sql,root,container,actor,entity,driver,
    rotatingReceiver,firstKeyChallengeBytes,possessionChallengeBytes});






}
main().finally(async()=>{
  const results=await Promise.allSettled([first.$disconnect(),second.$disconnect()]);
  for(const result of results)if(result.status==="rejected")throw result.reason;
}).then(()=>console.log("TAD_POP_ENROLLED_KEY_BRIDGE_PASS")).catch(error=>{console.error("Disposable enrolled-key bridge failed:",error.message);process.exitCode=1;});
