import test from "node:test";
import assert from "node:assert/strict";
import { commitCacheEntry } from "../../src/cache-transaction.ts";

function fixture() {
  const request = {};
  const writes = [];
  const tx = {
    error: null,
    objectStore(name) {
      assert.equal(name, "videos");
      return { put(entry) { writes.push(entry); return request; } };
    },
  };
  const db = {
    transaction(name, mode) {
      assert.equal(name, "videos");
      assert.equal(mode, "readwrite");
      return tx;
    },
  };
  return { db, tx, request, writes };
}

test("put success alone is not a durable write acknowledgement", async () => {
  const { db, tx, request, writes } = fixture();
  const entry = { url: "fixture-video", blob: new Blob(["synthetic"]) };
  let settled = false;
  const pending = commitCacheEntry(db, "videos", entry).then(() => {
    settled = true;
  });
  request.onsuccess?.();
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(writes, [entry]);
  tx.oncomplete();
  await pending;
  assert.equal(settled, true);
});

test("rollback after request success rejects the write", async () => {
  const { db, tx, request } = fixture();
  const pending = commitCacheEntry(db, "videos", {});
  request.onsuccess?.();
  tx.error = new Error("synthetic quota failure");
  tx.onabort();
  await assert.rejects(pending, /synthetic quota failure/);
});

test("abort and error without a database exception fail closed", async () => {
  for (const [event, expected] of [
    ["onabort", /CACHE_WRITE_ABORTED/],
    ["onerror", /CACHE_WRITE_FAILED/],
  ]) {
    const { db, tx } = fixture();
    const pending = commitCacheEntry(db, "videos", {});
    tx[event]();
    await assert.rejects(pending, expected);
  }
});

test("a synchronous transaction failure is propagated", async () => {
  const db = { transaction() { throw new Error("synthetic closed db"); } };
  await assert.rejects(commitCacheEntry(db, "videos", {}), /synthetic closed db/);
});
