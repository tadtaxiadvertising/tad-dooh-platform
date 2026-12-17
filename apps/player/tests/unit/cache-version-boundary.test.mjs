import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { legacyMediaCacheKey, mediaCacheKey, mediaChecksum } from "../../src/media-cache-key.ts";

const source = readFileSync(new URL("../../src/cache-manager.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../../src/workers/video-downloader.worker.js", import.meta.url), "utf8");
const sw = readFileSync(new URL("../../src/sw.ts", import.meta.url), "utf8");
const methods = source.slice(source.indexOf("  private async getVideoBlob("), source.indexOf("  async cacheVideos(")) +
  source.slice(source.indexOf("  private matchesCachedAsset("), source.indexOf("  async hasAssetAvailable("));
const asset = { url: "https://fixture.invalid/video.mp4", checksum: "v2", filename: "fixture" };
const old = new Blob(["old"]);
const fresh = new Blob(["fresh"]);

function fixture({ cached = { checksum: "v1", blob: old }, fail = false, download = fresh, writeFail = false } = {}) {
  const calls = [];
  const Engine = new Function("caches", "env", "fetch", "Response", "console",
    "legacyMediaCacheKey", "mediaCacheKey", "mediaChecksum",
    stripTypeScriptTypes("class Engine {\n" + methods + "}\n") + "\nreturn Engine;")(
    { async open() { calls.push("secondary"); return { async match() { return new Response(old); }, async put() { calls.push("secondary-write"); } }; } },
    { MAX_VIDEO_SIZE_BYTES: 57_671_680 },
    async (url, options) => { calls.push(options.cache); if (fail) throw Error("offline"); return new Response(download); },
    Response, { error() {} }, legacyMediaCacheKey, mediaCacheKey, mediaChecksum,
  );
  const engine = new Engine();
  Object.assign(engine, {
    async findCachedAsset(a) { return engine.matchesCachedAsset(cached, a) ? cached : null; },
    async evict() { calls.push("delete"); },
    async saveToIndexedDB(_asset, blob) { calls.push("write-" + await blob.text()); if (writeFail) throw Error("quota"); },
  });
  return { engine, calls };
}

test("version mismatch never relabels secondary cache bytes or deletes old row first", async () => {
  const { engine, calls } = fixture();
  assert.equal(await (await engine.getVideoBlob(asset)).text(), "fresh");
  assert.deepEqual(calls, ["no-store", "write-fresh"]);
});

test("failed replacement download and write do not delete old row", async () => {
  for (const options of [{ fail: true }, { writeFail: true }]) {
    const { engine, calls } = fixture(options);
    await assert.rejects(engine.getVideoBlob(asset));
    assert.equal(calls.includes("delete"), false);
    assert.equal(calls.includes("secondary"), false);
  }
});

test("matching version remains available offline", async () => {
  const { engine, calls } = fixture({ cached: { checksum: "v2", blob: fresh } });
  assert.equal(await engine.getVideoBlob(asset), fresh);
  assert.deepEqual(calls, []);
});

test("empty blob is not offline-ready and cannot be committed", async () => {
  const empty = new Blob([]);
  const { engine, calls } = fixture({ download: empty });
  assert.equal(engine.matchesCachedAsset({ checksum: "v2", blob: empty }, asset), false);
  await assert.rejects(engine.getVideoBlob(asset));
  assert.deepEqual(calls, ["no-store"]);
});

test("legacy no-checksum secondary cache remains available", async () => {
  const { engine, calls } = fixture({ cached: null });
  assert.equal(await (await engine.getVideoBlob({ ...asset, checksum: "no-checksum" })).text(), "old");
  assert.deepEqual(calls, ["secondary", "write-old"]);
});

test("control responses and explicit fresh media bypass service-worker cache", async () => {
  let handle;
  const network = [];
  const handler = sw.slice(sw.indexOf('self.addEventListener("fetch"'));
  new Function("self", "fetch", "caches", "cacheVideoRequest", "SHELL_CACHE",
    stripTypeScriptTypes(handler))(
    { addEventListener(_type, listener) { handle = listener; } },
    async (req) => { network.push(req.url); return "network"; },
    { match() { assert.fail("control/fresh request reached cache"); } },
    async () => "video-cache", "shell",
  );
  async function request(path, cache = "default") {
    let response;
    handle({ request: new Request("https://fixture.invalid" + path, { cache }), respondWith(pending) { response = pending; } });
    return response;
  }
  for (const path of ["/device/sync", "/sync/A", "/telemetry/playback", "/fleet/status"]) {
    assert.equal(await request(path), "network");
  }
  assert.equal(await request("/video.mp4", "no-store"), "network");
  assert.equal(await request("/video.mp4"), "video-cache");
  assert.equal(network.length, 5);
  assert.match(worker, /fetch\(task\.url,\s*\{\s*cache:\s*'no-store',\s*signal:\s*signal\s*\}\)/);
});
