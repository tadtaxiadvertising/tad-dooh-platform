import test from "node:test";
import assert from "node:assert/strict";
import { SyncCoordinator } from "../../src/sync-coordinator.ts";

function deferred() {
  let resolve;
  const promise = new Promise((ok) => { resolve = ok; });
  return { promise, resolve };
}

test("full and manifest share exclusivity through delayed cache eviction", async () => {
  const coordinator = new SyncCoordinator();
  const gate = deferred();
  const calls = [];
  const first = coordinator.enqueue("full", async () => {
    calls.push("full-start");
    await gate.promise;
    calls.push("full-eviction-finished");
  });
  const second = coordinator.enqueue("manifest", async () => {
    calls.push("manifest-start");
  });
  assert.deepEqual(calls, ["full-start"]);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ["full-start", "full-eviction-finished", "manifest-start"]);
});

test("one thousand wake-ups coalesce into one trailing full sync", async () => {
  const coordinator = new SyncCoordinator();
  const gate = deferred();
  let calls = 0;
  const work = async () => { calls++; await gate.promise; };
  const first = coordinator.enqueue("full", work);
  const pending = Array.from({ length: 1000 }, () => coordinator.enqueue("full", work));
  assert.equal(calls, 1);
  assert.ok(pending.every((promise) => promise === pending[0]));
  gate.resolve();
  await Promise.all([first, ...pending]);
  assert.equal(calls, 2);
});

test("preserves one pending request of each kind in FIFO order", async () => {
  const coordinator = new SyncCoordinator();
  const gate = deferred();
  const calls = [];
  const first = coordinator.enqueue("full", () => gate.promise);
  const manifest = coordinator.enqueue("manifest", async () => { calls.push("manifest"); });
  const full = coordinator.enqueue("full", async () => { calls.push("full"); });
  assert.equal(coordinator.enqueue("manifest", async () => assert.fail()), manifest);
  assert.equal(coordinator.enqueue("full", async () => assert.fail()), full);
  gate.resolve();
  await Promise.all([first, manifest, full]);
  assert.deepEqual(calls, ["manifest", "full"]);
});

test("invalidation cancels pending work and signals the active session", async () => {
  const coordinator = new SyncCoordinator();
  const gate = deferred();
  let signal;
  const first = coordinator.enqueue("full", async (current) => {
    signal = current;
    await gate.promise;
    assert.equal(current.aborted, true);
  });
  const stale = coordinator.enqueue("manifest", async () => assert.fail());
  coordinator.invalidate();
  assert.equal(signal.aborted, true);
  await stale;
  let started = false;
  const next = coordinator.enqueue("full", async (current) => {
    started = true;
    assert.equal(current.aborted, false);
  });
  assert.equal(started, false);
  gate.resolve();
  await Promise.all([first, next]);
  assert.equal(started, true);
});

test("a failed sync rejects its caller without poisoning later work", async () => {
  const coordinator = new SyncCoordinator();
  const first = coordinator.enqueue("full", async () => { throw new Error("synthetic failure"); });
  let completed = false;
  const next = coordinator.enqueue("manifest", async () => { completed = true; });
  await assert.rejects(first, /synthetic failure/);
  await next;
  assert.equal(completed, true);
});

test("repeated invalidation never releases a still-running operation", async () => {
  const coordinator = new SyncCoordinator();
  const gate = deferred();
  const active = coordinator.enqueue("full", () => gate.promise);
  coordinator.invalidate();
  const stale = coordinator.enqueue("full", async () => assert.fail());
  coordinator.invalidate();
  await stale;
  let calls = 0;
  const fresh = coordinator.enqueue("manifest", async () => { calls++; });
  assert.equal(calls, 0);
  gate.resolve();
  await Promise.all([active, fresh]);
  assert.equal(calls, 1);
});
