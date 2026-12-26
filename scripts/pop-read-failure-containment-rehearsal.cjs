// Actual player module and real Chromium IndexedDB, disposable loopback only.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const { chromium } = createRequire(path.join(root, "apps/driver/package.json"))("playwright");
const names = ["playback-queue","playback-queue-storage","playback-event-type","network-listeners"];
const modules = new Map(names.map(name => {
  const input = readFileSync(path.join(root,"apps/player/src",name+".ts"),"utf8");
  const result = ts.transpileModule(input,{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
    reportDiagnostics:true,
  });
  assert.equal(result.diagnostics.length,0);
  return ["/"+name,result.outputText];
}));
modules.set("/config",'export default { API_URL: location.origin, PLAYBACK_QUEUE_MAX_SIZE: 2, PLAYBACK_FLUSH_INTERVAL_MS: 300000 };');
let deliveries = 0;
const server = createServer((req,res) => {
  res.setHeader("Cache-Control","no-store");
  if (req.url === "/") {
    res.setHeader("Content-Type","text/html");
    res.end("<!doctype html><title>Disposable PoP queue fixture</title>");
  } else if (modules.has(req.url)) {
    res.setHeader("Content-Type","application/javascript");
    res.end(modules.get(req.url));
  } else if (req.url === "/telemetry/playback-batch" && req.method === "POST") {
    deliveries++;
    let body = "";
    req.on("data",chunk => {body+=chunk;});
    req.on("end",() => {
      const events = JSON.parse(body);
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify({success:true,processed:events.length,rejected:0}));
    });
  } else {res.writeHead(404);res.end();}
});
async function main() {
  await new Promise((resolve,reject) => {
    server.once("error",reject);
    server.listen(0,"127.0.0.1",resolve);
  });
  const origin = "http://127.0.0.1:"+server.address().port;
  const browser = await chromium.launch({headless:true});
  try {
    const context = await browser.newContext({serviceWorkers:"block"});
    await context.route("**/*",route =>
      new URL(route.request().url()).origin===origin ? route.continue():route.abort());
    const page = await context.newPage();
    await page.goto(origin);
    const result = await page.evaluate(async () => {
      const {PlaybackQueue} = await import("/playback-queue");
      const queue = new PlaybackQueue();
      const event = {device_id:"fixture-device",video_id:"fixture-video",timestamp:1700000000000,event_type:"play_start"};
      await queue.saveToQueue(event);
      await queue.saveToQueue({...event,event_type:"play_confirm"});
      await queue.saveToQueue({...event,timestamp:event.timestamp+1});
      const original = IDBObjectStore.prototype.getAll;
      async function failRead(mode) {
        IDBObjectStore.prototype.getAll = function(...args) {
          if (mode==="throw") throw new Error("FIXTURE_READ_THROW");
          if (mode==="request-error") {
            const tx = this.transaction;
            const fake = {result:undefined,onerror:null};
            queueMicrotask(() => {fake.onerror?.();tx.abort();});
            return fake;
          }
          const req = original.apply(this,args);
          req.addEventListener("success",()=>this.transaction.abort(),{once:true});
          return req;
        };
        try {
          const first = queue.flushQueue();
          const second = queue.flushQueue();
          if (first!==second) throw new Error("Concurrent flush did not share promise");
          try {await first;return "RESOLVED";} catch(error) {return error.message;}
        } finally {IDBObjectStore.prototype.getAll=original;}
      }
      const failures = [];
      for (const mode of ["throw","request-error","abort"]) failures.push(await failRead(mode));
      const db = await queue.dbReady;
      const count = () => new Promise((resolve,reject)=>{
        const tx=db.transaction("events","readonly");
        const req=tx.objectStore("events").count();
        tx.oncomplete=()=>resolve(req.result);
        tx.onabort=()=>reject(new Error("COUNT_ABORTED"));
        tx.onerror=()=>reject(new Error("COUNT_FAILED"));
      });
      const retained=await count();
      return {failures,retained};
    });
    assert.deepEqual(result.failures,["FIXTURE_READ_THROW","PLAYBACK_QUEUE_READ_FAILED","PLAYBACK_QUEUE_READ_ABORTED"]);
    assert.equal(result.retained,3);
    assert.equal(deliveries,0,"Failed reads must never send a batch");
    const recovered = await page.evaluate(async()=>{
      const {PlaybackQueue}=await import("/playback-queue");
      const queue=new PlaybackQueue();
      return [await queue.flushQueue(),await queue.flushQueue(),await queue.flushQueue()];
    });
    assert.deepEqual(recovered,[{sent:2,failed:0},{sent:1,failed:0},{sent:0,failed:0}]);
    assert.equal(deliveries,2);
    console.log("TAD_POP_READ_FAILURE_CONTAINMENT_PASS");
    await context.close();
  } finally {await browser.close();}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;}).finally(()=>server.close());
