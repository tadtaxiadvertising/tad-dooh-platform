"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash, webcrypto } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(execFile);
const api = path.resolve(__dirname,"..");
const db = "tad_pop_receipt_fixture";
const container = "tad-pop-adapter-" + randomUUID();
function docker(args,timeout=20000) {
  return exec("docker",["--host","unix:///var/run/docker.sock",...args],{timeout,maxBuffer:4*1024*1024});
}
async function sql(statement) {
  return (await docker(["exec",container,"psql","-X","-qAt","-v","ON_ERROR_STOP=1","-U","postgres","-d",db,"-c",statement])).stdout.trim();
}
async function main() {
  assert.deepEqual(process.argv.slice(2),["--isolated-docker"]);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"tad-pop-adapter-"));
  const socket=path.join(dir,"sock");
  fs.mkdirSync(socket);
  const clients=[];
  try {
    await docker(["run","--rm","--detach","--network","none","--name",container,
      "--mount","type=bind,source="+socket+",target=/var/run/postgresql",
      "-e","POSTGRES_HOST_AUTH_METHOD=trust","-e","POSTGRES_DB="+db,"postgres:16"],180000);
    let ready=false;
    for(let i=0;i<240;i++){
      try{
        ready=await sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text")===db+":true"
          && (await docker(["exec",container,"cat","/proc/1/comm"])).stdout.trim()==="postgres";
        if(ready)break;
      }catch{}
      await delay(250);
    }
    assert.ok(ready,"Disposable database unavailable");
    for(const file of ["device-credential-authority.sql","playback-event-receipts.sql","playback-event-receipts.contract.sql"]){
      await docker(["cp",path.join(api,"prisma/candidates",file),container+":/tmp/"+file]);
    }
    await docker(["exec",container,"psql","-X","-v","ON_ERROR_STOP=1","-U","postgres","-d",db,"-f","/tmp/playback-event-receipts.contract.sql"]);
    const url=new URL("postgresql://postgres@localhost/"+db);
    url.searchParams.set("host",socket);
    url.searchParams.set("connection_limit","2");
    url.searchParams.set("sslmode","disable");
    process.env.DATABASE_URL=url.href;
    const {PrismaClient}=require("@prisma/client");
    clients.push(new PrismaClient({datasources:{db:{url:url.href}}}));
    clients.push(new PrismaClient({datasources:{db:{url:url.href}}}));
    const [first,second]=clients;
    for(const client of clients){
      assert.deepEqual(await client.$queryRaw`SELECT current_database() AS db, inet_server_addr() IS NULL AS socket`,[{db,socket:true}]);
    }
    require("reflect-metadata");
    require("ts-node").register({transpileOnly:true,project:path.join(api,"tsconfig.json")});
    const {SignedPlaybackReceiptCandidate,signedPlaybackBytes}=require("../src/modules/telemetry/playback-signed-receipt.candidate.ts");
    const signed=new SignedPlaybackReceiptCandidate(first);
    await docker(["cp",path.join(api,"prisma/candidates/device-playback-first-key-binding.sql"),container+":/tmp/device-playback-first-key-binding.sql"]);
    await docker(["exec",container,"psql","-X","-v","ON_ERROR_STOP=1","-U","postgres","-d",db,"-f","/tmp/device-playback-first-key-binding.sql"]);
    const device="00000000-0000-4000-8000-000000000001";
    const other="00000000-0000-4000-8000-000000000002";
    async function makeKey(){
      const pair=await webcrypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
      assert.equal(pair.privateKey.extractable,false);
      const der=Buffer.from(await webcrypto.subtle.exportKey("spki",pair.publicKey));
      return {pair,spki:der.toString("base64url"),fingerprint:createHash("sha256").update(der).digest("hex")};
    }
    const approved=await makeKey(),unapproved=await makeKey();
    // Fixture-only independently seeded binding, not a real enrollment flow.
    await first.$executeRaw`INSERT INTO public.device_playback_first_key_binding(device_row_id,driver_id,generation,key_fingerprint)
      VALUES (${device}::uuid,'fixture-driver-a',1,${approved.fingerprint})`;
    assert.deepEqual(await second.$queryRaw`SELECT has_table_privilege('authenticated','public.device_playback_first_key_binding','INSERT') AS allowed`,[{allowed:false}]);
    await assert.rejects(first.$executeRaw`UPDATE public.device_playback_first_key_binding SET key_fingerprint=${unapproved.fingerprint}`);
    await assert.rejects(first.$executeRaw`DELETE FROM public.device_playback_first_key_binding`);
    await assert.rejects(first.$executeRaw`TRUNCATE public.device_playback_first_key_binding`);
    await assert.rejects(first.$executeRaw`INSERT INTO public.device_playback_first_key_binding(device_row_id,driver_id,generation,key_fingerprint)
      VALUES (${other}::uuid,'fixture-driver-b',1,${approved.fingerprint})`);
    const event={deviceRowId:device,generation:"1",deviceId:"fixture-a",eventId:randomUUID(),videoId:"archived-video",eventType:"END",occurredAtMs:1700000000123,lat:null,lng:0};
    const body=Buffer.from(JSON.stringify([event]));
    async function proof(key=approved,overrides={},payload=body){
      const fields={deviceRowId:device,generation:"1",issuedAtMs:Date.now(),...overrides};
      const signature=await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key.pair.privateKey,signedPlaybackBytes(fields,payload));
      return {...fields,publicKeySpki:key.spki,signature:Buffer.from(signature).toString("base64url")};
    }
    const count=()=>sql("SELECT count(*) FROM public.playback_event_receipts");
    const valid=await proof();
    assert.equal(await count(),"2");
    await assert.rejects(signed.receive(await proof(unapproved),body),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive(await proof(approved,{deviceRowId:other}),body),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive(await proof(approved,{generation:"2"}),body),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive(await proof(approved,{issuedAtMs:Date.now()-61000}),body),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive(await proof(approved,{issuedAtMs:Date.now()+60000}),body),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive(valid,Buffer.from(JSON.stringify([{...event,videoId:"changed"}]))),/POP_SIGNED_PROOF_DENIED/);
    await assert.rejects(signed.receive({...valid,signature:valid.signature+"="},body),/POP_SIGNED_PROOF_DENIED/);
    const forged=Buffer.from(JSON.stringify([{...event,deviceId:"fixture-b"}]));
    await assert.rejects(signed.receive(await proof(approved,{},forged),forged),/POP_RECEIPT_INVALID/);
    const wrongPurpose=Buffer.from(JSON.stringify(["TAD-DEVICE-POSSESSION-V1",device,"1",valid.issuedAtMs,createHash("sha256").update(body).digest("hex")]));
    const wrongSignature=await webcrypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},approved.pair.privateKey,wrongPurpose);
    await assert.rejects(signed.receive({...valid,signature:Buffer.from(wrongSignature).toString("base64url")},body),/POP_SIGNED_PROOF_DENIED/);
    assert.equal(await count(),"2");
    assert.deepEqual(await signed.receive(valid,body),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_NEW",event}]});
    const restarted=new SignedPlaybackReceiptCandidate(second);
    assert.deepEqual(await restarted.receive(valid,body),{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status:"RECEIVED_REPLAY",event}]});
    assert.equal(await count(),"3");
    await sql("UPDATE public.device_credential_authority SET generation=2,revoked_at=clock_timestamp() WHERE device_row_id='"+device+"'");
    await assert.rejects(restarted.receive(await proof(),body),/POP_SIGNED_PROOF_DENIED/);
    await sql("UPDATE public.device_credential_authority SET generation=3,revoked_at=NULL WHERE device_row_id='"+device+"'");
    await assert.rejects(restarted.receive(await proof(approved,{generation:"3"}),body),/POP_SIGNED_PROOF_DENIED/);
    assert.equal(await count(),"3");
    assert.equal(await sql("SELECT count(*) FROM public.playback_events"),"0");
  }finally{
    const disconnected=await Promise.allSettled(clients.map(client=>client.$disconnect()));
    try{await docker(["stop","--time","10",container],20000);}
    catch(error){if(!error.stderr?.includes("No such container")){await docker(["rm","-f",container]);throw error;}}
    fs.rmdirSync(socket);
    fs.rmdirSync(dir);
    for(const result of disconnected)if(result.status==="rejected")throw result.reason;
  }
  console.log("TAD_POP_SIGNED_FIRST_GENERATION_PASS");
}
main().catch(error=>{console.error("Disposable signed receipt failed:",error.message);process.exitCode=1;});
