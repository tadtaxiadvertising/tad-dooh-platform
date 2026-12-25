// Real Chromium IndexedDB storage contract; no production API, credentials or media.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { createRequire } = require("node:module");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const { chromium } = createRequire(path.join(root, "apps/driver/package.json"))("playwright");
const sourcePath = "apps/player/src/playback-queue-storage.ts";
const legacyRef = "f0890708f7b048d073b781cda981c883a70321cb";
const legacy = execFileSync("git", ["show", legacyRef + ":" + sourcePath], { cwd: root });
const current = readFileSync(path.join(root, sourcePath));
function blob(buffer) {
  return createHash("sha1").update("blob " + buffer.length + "\0").update(buffer).digest("hex");
}
assert.equal(blob(legacy), "041979d04407f4532f91be64afd04153f3ca5c12");
console.log("Current storage source blob:", blob(current));
function transpile(source) {
  const result = ts.transpileModule(source.toString("utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  assert.equal(result.diagnostics.length, 0);
  return result.outputText;
}
const modules = new Map([["/legacy.js", transpile(legacy)], ["/current.js", transpile(current)]]);
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url === "/") {
    res.setHeader("Content-Type", "text/html");
    res.end("<!doctype html><title>TAD synthetic storage fixture</title>");
  } else if (modules.has(req.url)) {
    res.setHeader("Content-Type", "application/javascript");
    res.end(modules.get(req.url));
  } else {
    res.writeHead(404);
    res.end();
  }
});
async function main() {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin);
    const init = async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("tad_playback_queue", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("events", { keyPath: "id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      window.db = db;
      window.legacyStorage = await import("/legacy.js");
      window.currentStorage = await import("/current.js");
      window.read = () => new Promise((resolve, reject) => {
        const tx = db.transaction("events");
        const request = tx.objectStore("events").getAll();
        tx.oncomplete = () => resolve(request.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      window.write = (version, event) => window[version].persistPlaybackEvent(db, "events", event, event.device_id);
      window.ack = (version, events) => window[version].removeAcknowledgedPlaybackEvents(db, "events", events);
    };
    const read = () => page.evaluate(() => window.read());
    const write = (version, event) => page.evaluate(({version, event}) => window.write(version, event), {version, event});
    const ack = (version, events) => page.evaluate(({version, events}) => window.ack(version, events), {version, events});
    const reload = async () => { await page.reload(); await page.evaluate(init); };
    await page.evaluate(init);
    const fixture = {device_id:"A", video_id:"fixture-video", timestamp:1700000000000, event_type:"play_start"};
    await write("legacyStorage", fixture);
    const [old] = await read();
    assert.equal(old.id, "fixture-video_1700000000000");
    await reload();
    assert.deepEqual(await read(), [old]);
    console.log("PASS legacy persists across reload");
    for (const e of [
      {...fixture, event_type:"play_confirm"},
      {...fixture, device_id:"B", event_type:"play_confirm"},
      {...fixture, event_type:"play_confirm", lat:19, lng:-70},
    ]) await write("currentStorage", e);
    const rows = await read();
    assert.equal(rows.length, 4);
    assert.equal(new Set(rows.map(r => r.id)).size, 4);
    assert.ok(rows.some(r => r.id === old.id));
    const v2 = rows.filter(r => r.id.startsWith("pop-v2:"));
    assert.equal(v2.length, 3);
    console.log("PASS legacy and three distinct v2 rows coexist");
    await ack("currentStorage", [v2[0]]);
    assert.deepEqual(await read(), rows.filter(r => r.id !== v2[0].id));
    await ack("currentStorage", [old]);
    const remaining = await read();
    assert.equal(remaining.length, 2);
    assert.ok(remaining.every(r => r.id.startsWith("pop-v2:")));
    console.log("PASS new reader acknowledges exact legacy and v2 keys");
    await reload();
    await ack("legacyStorage", remaining);
    assert.deepEqual(await read(), remaining);
    console.log("KNOWN LIMITATION: old ACK resolves without removing v2 rows");
    await write("legacyStorage", fixture);
    const before = await read();
    await assert.rejects(ack("legacyStorage", [remaining[0]]), /PLAYBACK_QUEUE_ACK_ABORTED/);
    assert.deepEqual(await read(), before);
    console.log("PASS old ACK aborts on conflicting legacy row; all rows retained");
    await reload();
    assert.deepEqual(await read(), before);
    await ack("currentStorage", before);
    assert.deepEqual(await read(), []);
    console.log("PASS forward recovery removes only explicitly acknowledged fixture rows");
    console.log("TAD_POP_STORAGE_VERSION_REHEARSAL_PASS (legacy rollback is NOT supported)");
    await context.close();
  } finally {
    await browser.close();
  }
}
main().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => server.close());
