import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { legacyMediaCacheKey, mediaCacheKey, mediaChecksum } from "../../src/media-cache-key.ts";

const workerSource = readFileSync(
  new URL("../../src/workers/video-downloader.worker.js", import.meta.url),
  "utf8",
).replace("import { legacyMediaCacheKey, mediaCacheKey, mediaChecksum } from '../media-cache-key.ts';", "");

/** Deterministic, transaction-aware IndexedDB fixture; no network/devices. */
function makeWorker({ failCacheWrite = false, failFetch = false, emptyBlob = false, fetchOverride } = {}) {
  const databases = new Map();
  const messages = [];
  let onMessage;
  function getDatabase(name) {
    if (databases.has(name)) return databases.get(name);
    const stores = new Map();
    const db = {
      stores,
      objectStoreNames: { contains: (key) => stores.has(key) },
      createObjectStore(key) { stores.set(key, new Map()); },
      transaction(storeName, mode) {
        const initial = stores.get(storeName);
        if (!initial) throw new Error("STORE_MISSING");
        let snapshot = new Map(initial);
        let pending = 0;
        let finished = false;
        const tx = {
          error: null, oncomplete: null, onabort: null, onerror: null,
          objectStore(nameOfStore) {
            assert.equal(nameOfStore, storeName);
            return {
              get(key) { return request(() => snapshot.get(key)); },
              getAll() { return request(() => Array.from(snapshot.values())); },
              put(value) {
                return request(() => {
                  if (failCacheWrite && name === "tad_video_cache") {
                    throw new Error("QUOTA_EXCEEDED");
                  }
                  snapshot.set(name === "tad_video_cache" ? value.url : value.id, value);
                });
              },
              delete(key) { return request(() => snapshot.delete(key)); },
            };
          },
        };
        function request(operation) {
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          pending++;
          queueMicrotask(() => {
            try {
              req.result = operation();
              req.onsuccess?.();
            } catch (error) {
              req.error = error;
              tx.error = error;
              finished = true;
              req.onerror?.();
              tx.onerror?.();
              tx.onabort?.();
            }
            pending--;
            if (pending === 0 && !finished) {
              queueMicrotask(() => {
                if (!finished && pending === 0) {
                  if (mode === "readwrite") stores.set(storeName, snapshot);
                  finished = true;
                  tx.oncomplete?.();
                }
              });
            }
          });
          return req;
        }
        return tx;
      },
    };
    databases.set(name, db);
    return db;
  }
  const indexedDB = {
    open(name) {
      const isNew = !databases.has(name);
      const db = getDatabase(name);
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  const fakeFetch = async (url) => failFetch
    ? { ok: false, status: 404, headers: { get: () => null } }
    : { ok: true, status: 200, headers: { get: () => null },
        blob: async () => new Blob(emptyBlob ? [] : ["fixture video " + url]) };
  const self = {
    addEventListener(type, listener) {
      if (type === "message") onMessage = listener;
    },
    postMessage(message) { messages.push(message); },
  };
  runInNewContext(workerSource, {
    indexedDB, fetch: fetchOverride ?? fakeFetch, self, Blob,
    legacyMediaCacheKey, mediaCacheKey, mediaChecksum,
    AbortController, setTimeout, clearTimeout,
    console: { warn() {} },
  }, { filename: "video-downloader.worker.js" });
  async function send(type, requestId, assets = []) {
    onMessage({ data: {
      type, requestId,
      payload: type === "SYNC_ASSETS" ? { assets } : { concurrency: 1 },
    } });
    const resultType = type === "SYNC_ASSETS" ? "SYNC_ASSETS_RESULT" : "DOWNLOAD_STATUS";
    for (let count = 0; count < 30000; count++) {
      const result = messages.find((item) =>
        item.type === resultType && item.requestId === requestId,
      );
      if (result) return result;
      await Promise.resolve();
    }
    throw new Error("WORKER_RESULT_NOT_RECEIVED");
  }
  return { databases, messages, send };
}

const asset = { url: "https://example.invalid/ad.mp4", filename: "ad.mp4", checksum: "test-sha" };

test("worker stores a real blob in the player video cache before reporting done", async () => {
  const ctx = makeWorker();
  assert.equal((await ctx.send("SYNC_ASSETS", "s1", [asset])).enqueued, 1);
  const status = await ctx.send("DOWNLOAD_ASSETS", "d1");
  assert.equal(status.finished, 1);
  assert.equal(status.failed, 0);
  const cached = ctx.databases.get("tad_video_cache").stores.get("videos").get(mediaCacheKey(asset));
  assert.equal(cached.checksum, asset.checksum);
  assert.ok(cached.blob instanceof Blob);
  assert.ok(cached.blob.size > 0);
  assert.equal(cached.size, cached.blob.size);
});

test("a pre-fix 'done' task without a cached blob must be downloaded again", async () => {
  const ctx = makeWorker();
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const tasks = ctx.databases.get("tad_player_download_queue").stores.get("tasks");
  tasks.clear();
  tasks.set(asset.url, { id: asset.url, ...asset, status: "done" });
  assert.equal((await ctx.send("SYNC_ASSETS", "s2", [asset])).enqueued, 1);
});

test("the worker processes all 16 manifest assets rather than silently clipping to 15", async () => {
  const ctx = makeWorker();
  const assets = Array.from({ length: 16 }, (_, i) => ({
    url: `https://example.invalid/video-${i}.mp4`,
    filename: `video-${i}.mp4`,
    checksum: `test-${i}`,
  }));
  assert.equal((await ctx.send("SYNC_ASSETS", "s1", assets)).enqueued, 16);
  assert.equal((await ctx.send("DOWNLOAD_ASSETS", "d1")).finished, 16);
  assert.equal(ctx.databases.get("tad_video_cache").stores.get("videos").size, 16);
});

test("a failed video-cache commit never reports a completed offline download", async () => {
  const ctx = makeWorker({ failCacheWrite: true });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const status = await ctx.send("DOWNLOAD_ASSETS", "d1");
  assert.equal(status.finished, 0);
  assert.equal(status.failed, 1);
});

test("HTTP errors do not manufacture downloaded offline media", async () => {
  const ctx = makeWorker({ failFetch: true });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const status = await ctx.send("DOWNLOAD_ASSETS", "d1");
  assert.equal(status.finished, 0);
  assert.equal(status.failed, 1);
});

test("a fully committed cached task is skipped without duplicate download work", async () => {
  const ctx = makeWorker();
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  await ctx.send("DOWNLOAD_ASSETS", "d1");
  const second = await ctx.send("SYNC_ASSETS", "s2", [asset]);
  assert.equal(second.enqueued, 0);
  assert.equal(second.skipped, 1);
});

test("a changed checksum requeues the same URL for a new content version", async () => {
  const ctx = makeWorker();
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  await ctx.send("DOWNLOAD_ASSETS", "d1");
  const changed = { ...asset, checksum: "different-checksum" };
  assert.equal((await ctx.send("SYNC_ASSETS", "s2", [changed])).enqueued, 1);
  await ctx.send("DOWNLOAD_ASSETS", "d2");
  const rows = ctx.databases.get("tad_video_cache").stores.get("videos");
  assert.equal(rows.get(mediaCacheKey(asset)).checksum, asset.checksum);
  assert.equal(rows.get(mediaCacheKey(changed)).checksum, "different-checksum");
  assert.equal(rows.size, 2);
});

test("empty media is never marked cached or completed", async () => {
  const ctx = makeWorker({ emptyBlob: true });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const status = await ctx.send("DOWNLOAD_ASSETS", "d1");
  assert.equal(status.finished, 0);
  assert.equal(status.failed, 1);
});

test("superseding a download aborts it and prevents stale commit before next starts", async () => {
  let finishOld;
  let startedOld;
  let oldSignal;
  const oldStarted = new Promise((resolve) => { startedOld = resolve; });
  const oldGate = new Promise((resolve) => { finishOld = resolve; });
  let calls = 0;
  const response = (value) => ({
    ok: true, headers: { get: () => null },
    blob: async () => new Blob([value]),
  });
  const ctx = makeWorker({ fetchOverride: async (_url, options) => {
    if (++calls === 1) {
      oldSignal = options.signal;
      startedOld();
      await oldGate; // deliberately ignores abort to verify real exclusivity
      return response("old");
    }
    return response("new");
  } });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const pending = ctx.send("DOWNLOAD_ASSETS", "d1");
  await oldStarted;
  const changed = { ...asset, checksum: "new-revision" };
  let next;
  try {
    await ctx.send("SYNC_ASSETS", "s2", [changed]);
    next = ctx.send("DOWNLOAD_ASSETS", "d2");
    assert.equal(oldSignal.aborted, true);
    assert.equal(calls, 1);
  } finally { finishOld(); }
  await Promise.all([pending, next]);
  const rows = ctx.databases.get("tad_video_cache").stores.get("videos");
  const tasks = ctx.databases.get("tad_player_download_queue").stores.get("tasks");
  assert.equal(rows.has(mediaCacheKey(asset)), false);
  assert.equal(await rows.get(mediaCacheKey(changed)).blob.text(), "new");
  assert.equal(tasks.size, 1);
  assert.equal(tasks.get(mediaCacheKey(changed)).status, "done");
  assert.equal(calls, 2);
});

test("legacy matching cached row is reused without rewriting it", async () => {
  const ctx = makeWorker();
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const rows = ctx.databases.get("tad_video_cache").stores.get("videos");
  rows.set(asset.url, { url: asset.url, checksum: asset.checksum, blob: new Blob(["legacy"]) });
  const result = await ctx.send("SYNC_ASSETS", "s2", [asset]);
  assert.equal(result.enqueued, 0);
  assert.equal(result.skipped, 1);
  assert.equal(rows.has(mediaCacheKey(asset)), false);
});

test("placeholder checksums with different explicit versions are isolated", async () => {
  const ctx = makeWorker();
  const a = { ...asset, checksum: "manual-upload", version: 1 };
  const b = { ...a, version: 2 };
  await ctx.send("SYNC_ASSETS", "s1", [a, b]);
  await ctx.send("DOWNLOAD_ASSETS", "d1");
  const rows = ctx.databases.get("tad_video_cache").stores.get("videos");
  assert.notEqual(mediaCacheKey(a), mediaCacheKey(b));
  assert.ok(rows.has(mediaCacheKey(a)));
  assert.ok(rows.has(mediaCacheKey(b)));
});

test("one hundred superseding manifests retain only the latest revision task", async () => {
  let downloads = 0;
  const ctx = makeWorker({ fetchOverride: async () => {
    downloads++;
    return { ok: true, headers: { get: () => null }, blob: async () => new Blob(["latest"]) };
  } });
  for (let i = 0; i < 100; i++) {
    await ctx.send("SYNC_ASSETS", "s" + i, [{ ...asset, checksum: "rev-" + i }]);
  }
  const latest = { ...asset, checksum: "rev-99" };
  const tasks = ctx.databases.get("tad_player_download_queue").stores.get("tasks");
  assert.equal(tasks.size, 1);
  assert.equal(tasks.has(mediaCacheKey(latest)), true);
  await ctx.send("DOWNLOAD_ASSETS", "d1");
  assert.equal(downloads, 1);
});

test("empty snapshot retires queue metadata but preserves committed offline bytes", async () => {
  const ctx = makeWorker();
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  await ctx.send("DOWNLOAD_ASSETS", "d1");
  await ctx.send("SYNC_ASSETS", "s2", []);
  assert.equal(ctx.databases.get("tad_player_download_queue").stores.get("tasks").size, 0);
  assert.equal(ctx.databases.get("tad_video_cache").stores.get("videos").has(mediaCacheKey(asset)), true);
  assert.equal((await ctx.send("DOWNLOAD_ASSETS", "d2")).finished, 0);
});

test("concurrent download wake-ups share one actual fetch", async () => {
  let finish;
  let entered;
  const gate = new Promise((resolve) => { finish = resolve; });
  const started = new Promise((resolve) => { entered = resolve; });
  let downloads = 0;
  const ctx = makeWorker({ fetchOverride: async () => {
    downloads++;
    entered();
    await gate;
    return { ok: true, headers: { get: () => null }, blob: async () => new Blob(["video"]) };
  } });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const first = ctx.send("DOWNLOAD_ASSETS", "d1");
  await started;
  const wakes = Array.from({ length: 20 }, (_, i) => ctx.send("DOWNLOAD_ASSETS", "w" + i));
  finish();
  await Promise.all([first, ...wakes]);
  assert.equal(downloads, 1);
});

test("a retired key requested again survives the canceled attempt without an error overwrite", async () => {
  let finishOld;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { finishOld = resolve; });
  let downloads = 0;
  const ctx = makeWorker({ fetchOverride: async () => {
    if (++downloads === 1) {
      entered();
      await gate;
      throw Error("old request canceled");
    }
    return { ok: true, headers: { get: () => null }, blob: async () => new Blob(["new attempt"]) };
  } });
  await ctx.send("SYNC_ASSETS", "s1", [asset]);
  const old = ctx.send("DOWNLOAD_ASSETS", "d1");
  await started;
  let next;
  try {
    await ctx.send("SYNC_ASSETS", "s2", []);
    await ctx.send("SYNC_ASSETS", "s3", [asset]);
    const rows = ctx.databases.get("tad_player_download_queue").stores.get("tasks");
    assert.equal(rows.get(mediaCacheKey(asset)).status, "pending");
    next = ctx.send("DOWNLOAD_ASSETS", "d2");
  } finally { finishOld(); }
  await Promise.all([old, next]);
  const rows = ctx.databases.get("tad_player_download_queue").stores.get("tasks");
  assert.equal(rows.get(mediaCacheKey(asset)).status, "done");
  assert.equal(downloads, 2);
  assert.equal(await ctx.databases.get("tad_video_cache").stores.get("videos")
    .get(mediaCacheKey(asset)).blob.text(), "new attempt");
});
