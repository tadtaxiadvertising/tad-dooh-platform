import test from "node:test";
import assert from "node:assert/strict";
import { prepareOfflinePlaylist, activateOfflinePlaylist } from "../../src/offline-playlist-ready.ts";

const assets = Object.freeze([
  { id: "VIDEO-1", url: "https://example.invalid/one.mp4", checksum: "checksum-1" },
  { id: "VIDEO-2", url: "https://example.invalid/two.mp4", checksum: "checksum-2" },
]);

function fakeCache({ failed = 0, missing = false, errorAt } = {}) {
  const calls = [];
  const cache = {
    async cacheVideos(items) {
      calls.push("schedule");
      assert.equal(items, assets);
      if (errorAt === "schedule") throw new Error("SCHEDULE_FAILED");
      return { cached: items.length, failed };
    },
    async hasMissingAssets(items) {
      calls.push("verify");
      assert.equal(items, assets);
      if (errorAt === "verify") throw new Error("CACHE_READ_FAILED");
      return missing;
    },
    async evictStaleAssets(items) {
      calls.push("evict");
      assert.equal(items, assets);
      if (errorAt === "evict") throw new Error("EVICTION_FAILED");
      return 1;
    },
  };
  return { cache, calls };
}

test("worker scheduling success alone cannot activate or evict previous offline playlist", async () => {
  const { cache, calls } = fakeCache({ missing: true });
  assert.equal(await prepareOfflinePlaylist(cache, assets), false);
  assert.deepEqual(calls, ["schedule", "verify"]);
});

test("fully cached new playlist is prepared without destructive cleanup", async () => {
  const { cache, calls } = fakeCache();
  assert.equal(await prepareOfflinePlaylist(cache, assets), true);
  assert.deepEqual(calls, ["schedule", "verify"]);
});

test("explicit failed downloads retain the currently playable offline cache", async () => {
  const { cache, calls } = fakeCache({ failed: 1 });
  assert.equal(await prepareOfflinePlaylist(cache, assets), false);
  assert.deepEqual(calls, ["schedule"]);
});

test("cache metadata read failure never causes eviction or playlist promotion", async () => {
  const { cache, calls } = fakeCache({ errorAt: "verify" });
  await assert.rejects(prepareOfflinePlaylist(cache, assets), /CACHE_READ_FAILED/);
  assert.deepEqual(calls, ["schedule", "verify"]);
});

test("cleanup failure is reported after confirmed publication", async () => {
  const { cache, calls } = fakeCache({ errorAt: "evict" });
  const signal = new AbortController().signal;
  await assert.rejects(activateOfflinePlaylist(
    cache, assets, signal,
    async () => { calls.push("publish"); return true; },
    () => calls.push("confirm"),
  ), /EVICTION_FAILED/);
  assert.deepEqual(calls, ["schedule", "verify", "publish", "confirm", "evict"]);
});

test("an empty authorized playlist needs no new download and can clear playback", async () => {
  const { cache, calls } = fakeCache();
  assert.equal(await prepareOfflinePlaylist(cache, []), true);
  assert.deepEqual(calls, []);
});

test("a later cache-ready retry can promote the manifest without changing its assets", async () => {
  let missing = true;
  let evictions = 0;
  const cache = {
    async cacheVideos() { return { cached: 2, failed: 0 }; },
    async hasMissingAssets() { return missing; },
    async evictStaleAssets() { evictions++; return 1; },
  };
  assert.equal(await prepareOfflinePlaylist(cache, assets), false);
  assert.equal(evictions, 0);
  missing = false; // Worker has now committed both blobs to IndexedDB.
  assert.equal(await prepareOfflinePlaylist(cache, assets), true);
  assert.equal(evictions, 0);
});

test("an invalidated session cannot start cache preparation", async () => {
  const { cache, calls } = fakeCache();
  const controller = new AbortController();
  controller.abort();
  assert.equal(await prepareOfflinePlaylist(cache, assets, controller.signal), false);
  assert.deepEqual(calls, []);
});

test("invalidation during verification prevents stale eviction", async () => {
  const controller = new AbortController();
  const { cache, calls } = fakeCache();
  cache.hasMissingAssets = async () => {
    calls.push("verify");
    controller.abort();
    return false;
  };
  assert.equal(await prepareOfflinePlaylist(cache, assets, controller.signal), false);
  assert.deepEqual(calls, ["schedule", "verify"]);
});

test("invalidation during cleanup leaves the already confirmed handoff recorded", async () => {
  const controller = new AbortController();
  const { cache, calls } = fakeCache();
  cache.evictStaleAssets = async () => {
    calls.push("evict");
    controller.abort();
    return 1;
  };
  assert.equal(await activateOfflinePlaylist(
    cache, assets, controller.signal,
    async () => { calls.push("publish"); return true; },
    () => calls.push("confirm"),
  ), false);
  assert.deepEqual(calls, ["schedule", "verify", "publish", "confirm", "evict"]);
});

test("cleanup waits for actual handoff acknowledgement", async () => {
  const { cache, calls } = fakeCache();
  let finish;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { finish = resolve; });
  const pending = activateOfflinePlaylist(
    cache, assets, new AbortController().signal,
    () => { calls.push("publish"); entered(); return gate; },
    () => calls.push("confirm"),
  );
  await started;
  assert.deepEqual(calls, ["schedule", "verify", "publish"]);
  finish(true);
  assert.equal(await pending, true);
  assert.deepEqual(calls, ["schedule", "verify", "publish", "confirm", "evict"]);
});

test("missing playback receipt retains prior files and hash", async () => {
  const { cache, calls } = fakeCache();
  assert.equal(await activateOfflinePlaylist(
    cache, assets, new AbortController().signal,
    async () => { calls.push("publish"); return false; },
    () => assert.fail("hash must not advance"),
  ), false);
  assert.deepEqual(calls, ["schedule", "verify", "publish"]);
});

test("session invalidated during handoff cannot confirm or clean up", async () => {
  const { cache, calls } = fakeCache();
  const controller = new AbortController();
  assert.equal(await activateOfflinePlaylist(
    cache, assets, controller.signal,
    async () => { calls.push("publish"); controller.abort(); return true; },
    () => assert.fail("invalidated session must not confirm"),
  ), false);
  assert.deepEqual(calls, ["schedule", "verify", "publish"]);
});

test("empty authorized playlist can confirm without deleting offline files", async () => {
  const { cache, calls } = fakeCache();
  assert.equal(await activateOfflinePlaylist(
    cache, [], new AbortController().signal,
    async () => { calls.push("publish"); return true; },
    () => calls.push("confirm"),
  ), true);
  assert.deepEqual(calls, ["publish", "confirm"]);
});

test("unready staged media never reaches publication", async () => {
  const { cache, calls } = fakeCache({ missing: true });
  assert.equal(await activateOfflinePlaylist(
    cache, assets, new AbortController().signal,
    async () => assert.fail("not ready"),
    () => assert.fail("not ready"),
  ), false);
  assert.deepEqual(calls, ["schedule", "verify"]);
});
