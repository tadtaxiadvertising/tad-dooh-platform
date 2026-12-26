// Disposable real Chromium contract. No production origin, media or keys.
const assert = require("node:assert/strict");
const { createHash, createPublicKey, verify } = require("node:crypto");
const { readFileSync, mkdtempSync, rmSync } = require("node:fs");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const { chromium } = createRequire(path.join(root, "apps/driver/package.json"))("playwright");
function compile(relative) {
  const source = readFileSync(path.join(root, relative), "utf8");
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0);
  return result.outputText;
}
const modules = new Map([
  ["/identity.js", compile("apps/player/src/device-key-storage.candidate.ts")],
  ["/queue.js", compile("apps/player/src/playback-queue-storage.ts")],
]);
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><title>Disposable identity fixture</title>");
  } else if (modules.has(req.url)) {
    res.setHeader("Content-Type", "application/javascript");
    res.end(modules.get(req.url));
  } else {
    res.writeHead(404);
    res.end();
  }
});
const profile = mkdtempSync(path.join(os.tmpdir(), "tad-key-fixture-"));
let context;
async function main() {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  async function launch() {
    context = await chromium.launchPersistentContext(profile, {
      headless: true, serviceWorkers: "block",
    });
    await context.route("**/*", route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = context.pages()[0] || await context.newPage();
    await page.goto(origin);
    await page.evaluate(async () => {
      window.identity = await import("/identity.js");
      window.queueStorage = await import("/queue.js");
      window.queueDb = await new Promise((resolve, reject) => {
        const r = indexedDB.open("tad_playback_queue", 1);
        r.onupgradeneeded = () => r.result.createObjectStore("events", { keyPath: "id" });
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      window.readQueue = () => new Promise((resolve, reject) => {
        const tx = window.queueDb.transaction("events", "readonly");
        const request = tx.objectStore("events").getAll();
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    });
    return page;
  }
  let page = await launch();
  const zero = "0".repeat(64);
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f), zero), null);
  await page.evaluate(async () => {
    const event = {device_id:"fixture-device",video_id:"fixture-video",timestamp:1700000000000,event_type:"play_start"};
    await window.queueStorage.persistPlaybackEvent(window.queueDb, "events", event, event.device_id);
  });
  const before = await page.evaluate(() => window.readQueue());
  assert.equal(before.length, 1);
  const enrolled = await page.evaluate(async () => {
    const results = await Promise.allSettled([
      window.identity.prepareFirstDeviceKey(),
      window.identity.prepareFirstDeviceKey(),
    ]);
    const winners = results.filter(x => x.status === "fulfilled");
    if (winners.length !== 1 || results.filter(x => x.status === "rejected").length !== 1) {
      throw new Error("Expected exactly one persisted key");
    }
    const handle = winners[0].value;
    return {fingerprint:handle.fingerprint, spki:Array.from(new Uint8Array(handle.publicKeySpki)), extractable:handle.privateKey.extractable};
  });
  assert.equal(enrolled.extractable, false);
  const spki = Buffer.from(enrolled.spki);
  assert.equal(spki.length, 91);
  assert.equal(createHash("sha256").update(spki).digest("hex"), enrolled.fingerprint);
  const publicKey = createPublicKey({key:spki,format:"der",type:"spki"});
  await context.close();
  context = undefined;
  // Full browser shutdown and restart, same isolated profile and origin.
  page = await launch();
  const challenge = Buffer.from("TAD synthetic persisted-key proof");
  const proof = await page.evaluate(async ({fingerprint, bytes}) => {
    const handle = await window.identity.loadDeviceKey(fingerprint);
    if (!handle) throw new Error("Persisted key missing");
    let exportDenied = false;
    try { await crypto.subtle.exportKey("pkcs8", handle.privateKey); }
    catch (error) { exportDenied = error.name === "InvalidAccessError"; }
    const sig = await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},handle.privateKey,Uint8Array.from(bytes));
    return {fingerprint:handle.fingerprint, exportDenied, signature:Array.from(new Uint8Array(sig))};
  }, {fingerprint:enrolled.fingerprint,bytes:[...challenge]});
  assert.equal(proof.fingerprint, enrolled.fingerprint);
  assert.equal(proof.exportDenied, true);
  assert.equal(verify("sha256",challenge,{key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(proof.signature)),true);
  await assert.rejects(page.evaluate(f => window.identity.loadDeviceKey(f),zero), /IDENTITY_FINGERPRINT_MISMATCH/);
  await assert.rejects(page.evaluate(() => window.identity.prepareFirstDeviceKey()), /IDENTITY_STORAGE_WRITE_FAILED/);
  assert.deepEqual(await page.evaluate(() => window.readQueue()),before);
  console.log("PASS persisted non-extractable key and exact fingerprint across browser restart");
  // Simulate lost identity in this disposable browser only. Never delete the queue.
  await page.evaluate(() => new Promise((resolve,reject) => {
    const r = indexedDB.deleteDatabase("tad_device_identity_candidate_v1");
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("Identity fixture deletion blocked"));
  }));
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f),enrolled.fingerprint),null);
  assert.equal(await page.evaluate(f => window.identity.loadDeviceKey(f),enrolled.fingerprint),null);
  assert.deepEqual(await page.evaluate(() => window.readQueue()),before);
  console.log("TAD_PLAYER_DEVICE_KEY_PERSISTENCE_PASS");
}
main().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(async () => {
  try { if (context) await context.close(); }
  finally { server.close(); rmSync(profile,{recursive:true,force:true}); }
});
