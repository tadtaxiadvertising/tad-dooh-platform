"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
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
function gate() {
  let release;
  const ready=new Promise(resolve=>{release=resolve;});
  return {ready,release};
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
    const {PlaybackReceiptAdapterCandidate}=require("../src/modules/telemetry/playback-receipt-adapter.candidate.ts");
    const adapter=new PlaybackReceiptAdapterCandidate(first);
    const other=new PlaybackReceiptAdapterCandidate(second);
    const scope={deviceRowId:"00000000-0000-4000-8000-000000000001",generation:"1",deviceId:"fixture-a",driverId:"fixture-driver-a"};
    const make=()=>({deviceRowId:scope.deviceRowId,generation:scope.generation,deviceId:scope.deviceId,eventId:randomUUID(),videoId:"archived-video",eventType:"END",occurredAtMs:1700000000123,lat:19,lng:null});
    const expectReceipt=(response,event,status)=>assert.deepEqual(response,{protocol:"TAD-POP-RECEIPT-V1",receipts:[{status,event}]});
    const count=()=>sql("SELECT count(*) FROM public.playback_event_receipts");
    assert.equal(await count(),"2");
    const a=make();
    expectReceipt(await adapter.receive(scope,[a]),a,"RECEIVED_NEW");
    expectReceipt(await other.receive(scope,[a]),a,"RECEIVED_REPLAY");
    const b=make();
    expectReceipt(await adapter.receive(scope,[{...a,videoId:"conflict"},b]),b,"RECEIVED_NEW");
    assert.equal(await count(),"4");
    await assert.rejects(adapter.receive(scope,[a,a]),/POP_RECEIPT_INVALID/);
    await assert.rejects(adapter.receive(scope,[{...a,generation:"2"}]),/POP_RECEIPT_INVALID/);
    await assert.rejects(adapter.receive(scope,[{...a,lat:NaN}]),/POP_RECEIPT_INVALID/);
    await assert.rejects(adapter.receive(scope,[{...a,occurredAtMs:Date.now()+120000}]),/POP_RECEIPT_INVALID/);
    await assert.rejects(adapter.receive({...scope,driverId:"fixture-driver-b"},[a]),/POP_RECEIPT_AUTHORITY_CHANGED/);
    assert.equal(await count(),"4");
    const rollback=make();
    const broken=new PlaybackReceiptAdapterCandidate({
      $transaction:(callback,options)=>first.$transaction(async tx=>{
        await callback(tx);
        throw new Error("fixture-rollback");
      },options)
    });
    await assert.rejects(broken.receive(scope,[rollback]),/fixture-rollback/);
    assert.equal(await count(),"4");
    expectReceipt(await adapter.receive(scope,[rollback]),rollback,"RECEIVED_NEW");
    const pending=make(),written=gate(),commit=gate();
    const gated=new PlaybackReceiptAdapterCandidate({
      $transaction:(callback,options)=>first.$transaction(async tx=>{
        const result=await callback(tx);
        written.release();
        await commit.ready;
        return result;
      },{...options,timeout:15000})
    });
    const firstResponse=gated.receive(scope,[pending]);
    const firstOutcome=firstResponse.then(value=>({value}),error=>({error}));
    await Promise.race([written.ready,firstOutcome.then(outcome=>{throw outcome.error??new Error("Early receipt");})]);
    let settled=false;
    firstResponse.then(()=>{settled=true;},()=>{settled=true;});
    const retry=other.receive(scope,[pending]);
    const retryOutcome=retry.then(value=>({value}),error=>({error}));
    try{
      let waiting=false;
      for(let i=0;i<30;i++){
        if(await sql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%INSERT INTO public.playback_event_receipts%'")==="1"){waiting=true;break;}
        await delay(75);
      }
      assert.ok(waiting,"No concurrent insert lock observed");
      assert.equal(settled,false);
      assert.equal(await count(),"5");
    }finally{commit.release();}
    expectReceipt((await firstOutcome).value,pending,"RECEIVED_NEW");
    expectReceipt((await retryOutcome).value,pending,"RECEIVED_REPLAY");
    assert.equal(await count(),"6");
    await sql("UPDATE public.device_credential_authority SET generation=2,revoked_at=clock_timestamp() WHERE device_row_id='00000000-0000-4000-8000-000000000001'");
    await assert.rejects(adapter.receive(scope,[pending]),/POP_RECEIPT_AUTHORITY_CHANGED/);
    assert.equal(await count(),"6");
    assert.equal(await sql("SELECT count(*) FROM public.playback_events"),"0");
  }finally{
    const disconnected=await Promise.allSettled(clients.map(client=>client.$disconnect()));
    try{await docker(["stop","--time","10",container],20000);}
    catch(error){if(!error.stderr?.includes("No such container")){await docker(["rm","-f",container]);throw error;}}
    fs.rmdirSync(socket);
    fs.rmdirSync(dir);
    for(const result of disconnected)if(result.status==="rejected")throw result.reason;
  }
  console.log("TAD_POP_COMMITTED_RECEIPT_ADAPTER_PASS");
}
main().catch(error=>{console.error("Disposable receipt adapter failed:",error.message);process.exitCode=1;});
