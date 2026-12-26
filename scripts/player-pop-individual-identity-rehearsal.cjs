// Real persistent Chromium profile. No production origin or media.
const assert = require("node:assert/strict");
const { readFileSync, mkdtempSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const { chromium } = createRequire(path.join(root,"apps/driver/package.json"))("playwright");
function compile(file) {
  const result = ts.transpileModule(readFileSync(path.join(root,file),"utf8"),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
    reportDiagnostics:true,
  });
  assert.equal(result.diagnostics.length,0);
  return result.outputText;
}
const modules = new Map([
  ["/candidate.js",compile("apps/player/src/playback-individual-storage.candidate.ts")],
  ["/legacy.js",compile("apps/player/src/playback-queue-storage.ts")],
]);
const server = createServer((req,res)=>{
  res.setHeader("Cache-Control","no-store");
  if(req.url==="/"){
    res.setHeader("Content-Type","text/html");
    res.end("<!doctype html><title>Disposable PoP identity fixture</title>");
  }else if(modules.has(req.url)){
    res.setHeader("Content-Type","application/javascript");
    res.end(modules.get(req.url));
  }else{res.writeHead(404);res.end();}
});
const profile=mkdtempSync(path.join(os.tmpdir(),"tad-pop-identity-"));
let context;
const scope={deviceRowId:"00000000-0000-4000-8000-000000000001",generation:"1",deviceId:"fixture-tablet"};
const capture={videoId:"archived-video",eventType:"END",occurredAtMs:1700000000123,lat:19,lng:-70};
async function main(){
  await new Promise((resolve,reject)=>{
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const origin="http://127.0.0.1:"+server.address().port;
  async function launch(){
    context=await chromium.launchPersistentContext(profile,{headless:true,serviceWorkers:"block"});
    await context.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=context.pages()[0]||await context.newPage();
    await page.goto(origin);
    await page.evaluate(async()=>{
      window.candidate=await import("/candidate.js");
      window.legacy=await import("/legacy.js");
      window.legacyDb=await new Promise((resolve,reject)=>{
        const request=indexedDB.open("tad_playback_queue",1);
        request.onupgradeneeded=()=>request.result.createObjectStore("events",{keyPath:"id"});
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      window.readLegacy=()=>new Promise((resolve,reject)=>{
        const tx=window.legacyDb.transaction("events","readonly");
        const request=tx.objectStore("events").getAll();
        tx.oncomplete=()=>resolve(request.result);
        tx.onabort=()=>reject(tx.error);
        tx.onerror=()=>reject(tx.error);
      });
    });
    return page;
  }
  let page=await launch();
  await page.evaluate(async()=>{
    const event={device_id:"fixture-tablet",video_id:"archived-video",timestamp:1700000000123,event_type:"play_confirm"};
    await window.legacy.persistPlaybackEvent(window.legacyDb,"events",event,event.device_id);
  });
  const legacy=await page.evaluate(()=>window.readLegacy());
  assert.equal(legacy.length,1);
  const read=(s=scope,limit=200)=>page.evaluate(({s,limit})=>window.candidate.readIndividualPlayback(s,limit),{s,limit});
  const persist=event=>page.evaluate(event=>window.candidate.persistIndividualPlayback(event),event);
  const prepare=(s=scope)=>page.evaluate(({s,capture})=>window.candidate.prepareIndividualPlayback(s,capture),{s,capture});
  assert.deepEqual(await read(),[]);
  const a=await prepare(),b=await prepare();
  assert.notEqual(a.eventId,b.eventId);
  assert.match(a.eventId,/^[0-9a-f-]{36}$/);
  await Promise.all([persist(a),persist(a),persist(b)]);
  assert.equal((await read()).length,2);
  assert.equal((await read(scope,1)).length,1);
  await assert.rejects(persist({...a,videoId:"different"}),/POP_INDIVIDUAL_CONFLICT/);
  await assert.rejects(persist({...a,generation:"2"}),/POP_INDIVIDUAL_CONFLICT/);
  await assert.rejects(prepare({...scope,generation:"1\n"}),/POP_INDIVIDUAL_INVALID/);
  await assert.rejects(read(scope,201),/POP_INDIVIDUAL_READ_INVALID/);
  const aborted=await prepare();
  await assert.rejects(page.evaluate(async event=>{
    const original=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args){
      const request=original.apply(this,args);
      request.addEventListener("success",()=>this.transaction.abort(),{once:true});
      return request;
    };
    try{await window.candidate.persistIndividualPlayback(event);}
    finally{IDBObjectStore.prototype.add=original;}
  },aborted),/POP_INDIVIDUAL_WRITE_FAILED/);
  assert.equal((await read()).length,2);
  await persist(aborted);
  const oldGeneration=await read();
  assert.equal(oldGeneration.length,3);
  const nextScope={...scope,generation:"2"};
  const next=await prepare(nextScope);
  await persist(next);
  assert.deepEqual(await read(nextScope),[next]);
  assert.deepEqual(await read({...scope,deviceRowId:"00000000-0000-4000-8000-000000000002"}),[]);
  assert.deepEqual(await page.evaluate(()=>window.readLegacy()),legacy);
  await context.close();
  context=undefined;
  page=await launch();
  assert.deepEqual(await read(),oldGeneration);
  assert.deepEqual(await read(nextScope),[next]);
  await persist(a);
  assert.deepEqual(await read(),oldGeneration);
  await assert.rejects(read({...scope,deviceId:"reassigned-hardware"}),/POP_INDIVIDUAL_STORED_INVALID/);
  // Even the legacy aggregate-ACK cleanup cannot address this separate database.
  await page.evaluate(async()=>window.legacy.removeAcknowledgedPlaybackEvents(window.legacyDb,"events",await window.readLegacy()));
  assert.deepEqual(await page.evaluate(()=>window.readLegacy()),[]);
  assert.deepEqual(await read(),oldGeneration);
  assert.deepEqual(await read(nextScope),[next]);
  await context.close();
  context=undefined;
  console.log("TAD_POP_INDIVIDUAL_IDENTITY_PERSISTENCE_PASS");
}
main().catch(error=>{console.error(error.message);process.exitCode=1;}).finally(async()=>{
  try{if(context)await context.close();}
  finally{server.close();rmSync(profile,{recursive:true,force:true});}
});
