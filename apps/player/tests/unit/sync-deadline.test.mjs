import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { withSyncDeadline } from "../../src/sync-deadline.ts";

function abortable(signal) {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")), {
      once: true,
    });
  });
}

test("successful work returns and removes the parent listener", async () => {
  const parent = new AbortController();
  assert.equal(await withSyncDeadline(parent.signal, async () => 42), 42);
  assert.equal(getEventListeners(parent.signal, "abort").length, 0);
});

test("deadline aborts cooperative work including response body", async () => {
  const parent = new AbortController();
  await assert.rejects(withSyncDeadline(parent.signal, abortable, 10), /aborted/);
  assert.equal(getEventListeners(parent.signal, "abort").length, 0);
  assert.equal(parent.signal.aborted, false);
});

test("parent cancellation aborts the network operation", async () => {
  const parent = new AbortController();
  const pending = withSyncDeadline(parent.signal, abortable);
  parent.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(getEventListeners(parent.signal, "abort").length, 0);
});

test("invalidated session never starts work", async () => {
  const parent = new AbortController();
  parent.abort();
  await assert.rejects(withSyncDeadline(parent.signal, async () => {
    assert.fail("unexpected network call");
  }), /SYNC_SESSION_INVALIDATED/);
});

test("noncooperative work must settle before the deadline rejects", async () => {
  const parent = new AbortController();
  let finish;
  let child;
  let settled = false;
  const pending = withSyncDeadline(parent.signal, (signal) => {
    child = signal;
    return new Promise((resolve) => { finish = resolve; });
  }, 5);
  const observed = pending.finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(child.aborted, true);
  assert.equal(settled, false);
  finish("late");
  await assert.rejects(observed, /SYNC_REQUEST_ABORTED/);
});

test("invalid limits are rejected before starting work", async () => {
  const parent = new AbortController();
  for (const value of [0, -1, NaN, Infinity, 1.5]) {
    await assert.rejects(withSyncDeadline(parent.signal, async () => {
      assert.fail("unexpected network call");
    }, value), /INVALID_SYNC_DEADLINE/);
  }
});
