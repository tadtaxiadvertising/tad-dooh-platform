"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, randomBytes } = require("node:crypto");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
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
  let browser, server, profile;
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
    const root=path.resolve(api,"../..");
    const ts=require("typescript");
    const {chromium}=createRequire(path.join(root,"apps/driver/package.json"))("playwright");
    const modules=new Map();
    for(const name of ["playback-individual-storage.candidate","playback-individual-delivery.candidate","playback-queue-storage"]){
      const result=ts.transpileModule(fs.readFileSync(path.join(root,"apps/player/src",name+".ts"),"utf8"),{
        compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},reportDiagnostics:true
      });
      assert.equal(result.diagnostics.length,0);
      modules.set("/"+name,result.outputText);
    }
    const trustedScope={deviceRowId:"00000000-0000-4000-8000-000000000001",generation:"1",deviceId:"fixture-a",driverId:"fixture-driver-a"};
    const scope={deviceRowId:trustedScope.deviceRowId,generation:"1",deviceId:"fixture-a"};
    const token=randomBytes(32).toString("hex");
    let mode="normal", requests=0;
    const statuses=[];
    const dropped=[];
    const send=(res,status,value)=>{
      res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify(value));
    };
    server=createServer(async(req,res)=>{
      try{
        res.setHeader("Cache-Control","no-store");
        if(req.method==="GET"&&req.url==="/"){
          res.setHeader("Content-Type","text/html");
          res.end("<!doctype html><title>Disposable HTTP receipt fixture</title>");
          return;
        }
        if(req.method==="GET"&&modules.has(req.url)){
          res.setHeader("Content-Type","application/javascript");
          res.end(modules.get(req.url));
          return;
        }
        if(req.method!=="POST"||req.url!=="/telemetry/playback-receipts"){
          send(res,404,{error:"NOT_FOUND"});return;
        }
        requests++;
        // Synthetic bearer mapping only. Never derive authority from JSON.
        if(req.headers.authorization!=="Bearer "+token){
          send(res,403,{error:"DENIED"});return;
        }
        if(req.headers["content-type"]!=="application/json"){
          send(res,415,{error:"INVALID_TYPE"});return;
        }
        const chunks=[];let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          if(size>1024*1024){send(res,413,{error:"TOO_LARGE"});return;}
          chunks.push(chunk);
        }
        const events=JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const requestMode=mode;
        const result=await adapter.receive(trustedScope,events);
        statuses.push(result.receipts.map(r=>r.status));
        if(requestMode==="drop"){
          // The adapter has returned only after the real database commit.
          dropped.push({events,receipts:result.receipts});
          res.destroy();return;
        }
        if(requestMode==="error"){send(res,503,result);return;}
        if(requestMode==="malformed"){
          res.writeHead(200,{"Content-Type":"application/json"});
          res.end("{");return;
        }
        if(requestMode==="oversized"){
          res.writeHead(200,{"Content-Type":"application/json"});
          res.end(" ".repeat(1024*1024+1));return;
        }
        if(requestMode==="mismatch"){
          send(res,200,{...result,receipts:result.receipts.map(r=>({...r,event:{...r.event,videoId:"wrong"}}))});return;
        }
        send(res,200,result);
      }catch(error){
        if(!res.destroyed&&!res.headersSent)send(res,error.getStatus?.()||500,{error:"RECEIPT_FAILED"});
        else res.destroy();
      }
    });
    await new Promise((resolve,reject)=>{
      server.once("error",reject);
      server.listen(0,"127.0.0.1",resolve);
    });
    const origin="http://127.0.0.1:"+server.address().port;
    profile=fs.mkdtempSync(path.join(os.tmpdir(),"tad-pop-http-profile-"));
    let page;
    async function launch(){
      browser=await chromium.launchPersistentContext(profile,{headless:true,serviceWorkers:"block"});
      await browser.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      page=browser.pages()[0]||await browser.newPage();
      await page.goto(origin);
      await page.evaluate(async()=>{
        window.storage=await import("/playback-individual-storage.candidate");
        window.delivery=await import("/playback-individual-delivery.candidate");
        window.legacy=await import("/playback-queue-storage");
        window.legacyDb=await new Promise((resolve,reject)=>{
          const req=indexedDB.open("tad_playback_queue",1);
          req.onupgradeneeded=()=>req.result.createObjectStore("events",{keyPath:"id"});
          req.onsuccess=()=>resolve(req.result);
          req.onerror=()=>reject(req.error);
        });
        window.readLegacy=()=>new Promise((resolve,reject)=>{
          const tx=window.legacyDb.transaction("events","readonly");
          const req=tx.objectStore("events").getAll();
          tx.oncomplete=()=>resolve(req.result);
          tx.onabort=()=>reject(tx.error);
        });
      });
    }
    await launch();
    const read=()=>page.evaluate(scope=>window.storage.readIndividualPlayback(scope,200),scope);
    const count=()=>sql("SELECT count(*) FROM public.playback_event_receipts");
    const flush=(credential=token)=>page.evaluate(({scope,credential})=>
      window.delivery.flushIndividualPlayback(scope,events=>fetch("/telemetry/playback-receipts",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+credential},
        body:JSON.stringify(events),credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)
      }),200),{scope,credential});
    const capture=()=>page.evaluate(async scope=>{
      const event=window.storage.prepareIndividualPlayback(scope,{videoId:"archived-video",eventType:"END",occurredAtMs:1700000000123,lat:19,lng:null});
      await window.storage.persistIndividualPlayback(event);return event;
    },scope);
    await page.evaluate(async()=>{
      const event={device_id:"fixture-a",video_id:"legacy-video",timestamp:1700000000123,event_type:"play_confirm"};
      await window.legacy.persistPlaybackEvent(window.legacyDb,"events",event,event.device_id);
    });
    const legacy=await page.evaluate(()=>window.readLegacy());
    assert.equal(legacy.length,1);
    assert.equal(await count(),"2");
    const a=await capture(),b=await capture();
    assert.notEqual(a.eventId,b.eventId);
    const pending=await read();
    assert.equal(pending.length,2);
    await assert.rejects(flush("wrong-fixture-token"),/POP_RECEIPT_HTTP_INVALID/);
    assert.deepEqual(await read(),pending);
    assert.equal(await count(),"2");
    mode="drop";
    await assert.rejects(flush());
    assert.deepEqual(await read(),pending);
    assert.equal(await count(),"4");
    // A transport may retry the POST after a connection reset. Require the
    // first committed attempt to be new, every later one an exact replay,
    // and every request/receipt to cover precisely the original sent batch.
    assert.ok(dropped.length>=1,"No committed response was dropped");
    for(const [index,attempt] of dropped.entries()){
      assert.deepEqual(attempt.events,pending);
      assert.deepEqual(attempt.receipts.map(r=>r.status),Array(2).fill(index===0?"RECEIVED_NEW":"RECEIVED_REPLAY"));
      assert.deepEqual(attempt.receipts.map(r=>r.event),pending);
    }
    console.log("TAD_POP_HTTP_DROP_COMMITTED_ATTEMPTS="+dropped.length);
    await browser.close();browser=undefined;
    await launch();
    assert.deepEqual(await read(),pending);
    for(const bad of ["error","malformed","oversized","mismatch"]){
      mode=bad;
      const beforeBad=statuses.length;
      await assert.rejects(flush());
      assert.ok(statuses.length>beforeBad,"Response fault did not reach committed adapter: "+bad);
      assert.ok(statuses.slice(beforeBad).every(values=>values.length===2&&values.every(value=>value==="RECEIVED_REPLAY")));
      console.log("TAD_POP_HTTP_REJECTED_MODE="+bad);
      assert.deepEqual(await read(),pending);
      assert.equal(await count(),"4");
    }
    mode="normal";
    assert.deepEqual(await flush(),{attempted:2,removed:2});
    assert.deepEqual(statuses.at(-1),["RECEIVED_REPLAY","RECEIVED_REPLAY"]);
    assert.equal(await count(),"4");
    assert.deepEqual(await read(),[]);
    const beforeEmpty=requests;
    assert.deepEqual(await flush(),{attempted:0,removed:0});
    assert.equal(requests,beforeEmpty);
    console.log("TAD_POP_HTTP_LOST_RESPONSE_RECOVERY_PASS");
    const conflict=await capture(),valid=await capture();
    await adapter.receive(trustedScope,[{...conflict,videoId:"other-persisted-payload"}]);
    assert.deepEqual(await flush(),{attempted:2,removed:1});
    assert.deepEqual(await read(),[conflict]);
    assert.equal(await count(),"6");
    assert.deepEqual(statuses.at(-1),["RECEIVED_NEW"]);
    assert.equal(await sql("SELECT count(*) FROM public.playback_event_receipts WHERE event_id='"+valid.eventId+"'"),"1");
    assert.deepEqual(await flush(),{attempted:1,removed:0});
    assert.deepEqual(await read(),[conflict]);
    await sql("UPDATE public.device_credential_authority SET generation=2,revoked_at=clock_timestamp() WHERE device_row_id='00000000-0000-4000-8000-000000000001'");
    await assert.rejects(flush(),/POP_RECEIPT_HTTP_INVALID/);
    assert.deepEqual(await read(),[conflict]);
    assert.equal(await count(),"6");
    assert.equal(await sql("SELECT count(*) FROM public.playback_events"),"0");
    assert.deepEqual(await page.evaluate(()=>window.readLegacy()),legacy);
    console.log("TAD_POP_HTTP_PARTIAL_AND_REVOCATION_PASS");
  }finally{
    try {
      if(browser)await browser.close();
      if(server)await new Promise(resolve=>{server.closeAllConnections();server.close(resolve);});
      if(profile)fs.rmSync(profile,{recursive:true,force:true});
    }finally{
    const disconnected=await Promise.allSettled(clients.map(client=>client.$disconnect()));
    try{await docker(["stop","--time","10",container],20000);}
    catch(error){if(!error.stderr?.includes("No such container")){await docker(["rm","-f",container]);throw error;}}
    fs.rmdirSync(socket);
    fs.rmdirSync(dir);
    for(const result of disconnected)if(result.status==="rejected")throw result.reason;
    }
  }
  console.log("TAD_POP_HTTP_RECOVERY_E2E_PASS");
}
main().catch(error=>{console.error("Disposable HTTP receipt recovery failed:",error.message);process.exitCode=1;});
