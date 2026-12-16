import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../../src/sync-manager.ts", import.meta.url), "utf8");
const enforcer = readFileSync(new URL("../../src/killswitch.ts", import.meta.url), "utf8");
const method = source.slice(
  source.indexOf("  private applySyncAuthorization("),
  source.indexOf("  private async postDeviceSync("),
);
const Engine = new Function(
  stripTypeScriptTypes("class Engine {\n" + method + "}\n") + "\nreturn Engine;",
)();

function fixture() {
  const calls = [];
  let blocked = true;
  const engine = new Engine();
  Object.assign(engine, {
    lastSyncHash: "old",
    revokeOfflineLicense() { calls.push("revoke"); },
    cacheManager: { retirePendingDownloads() { calls.push("retire"); } },
    onKillSwitch(reason) { blocked = true; calls.push(reason); },
    onSyncAuthorized() {
      calls.push("authorized");
      const previous = blocked;
      blocked = false;
      return previous;
    },
  });
  return { engine, calls, isBlocked: () => blocked };
}

test("invalidated session cannot change authorization in either direction", () => {
  const controller = new AbortController();
  controller.abort();
  const { engine, calls, isBlocked } = fixture();
  for (const value of [true, false]) {
    assert.equal(engine.applySyncAuthorization(controller.signal, value, "fixture"), false);
  }
  assert.deepEqual(calls, []);
  assert.equal(engine.lastSyncHash, "old");
  assert.equal(isBlocked(), true);
});

test("missing or malformed full-sync directive cannot unlock playback", () => {
  const { engine, calls, isBlocked } = fixture();
  const signal = new AbortController().signal;
  for (const value of [undefined, null, 0, 1, "false", {}]) {
    assert.equal(engine.applySyncAuthorization(signal, value, "fixture"), false);
  }
  assert.deepEqual(calls, []);
  assert.equal(isBlocked(), true);
});

test("current denial revokes license and resets the delta hash", () => {
  const { engine, calls } = fixture();
  assert.equal(engine.applySyncAuthorization(new AbortController().signal, true, "fixture"), false);
  assert.deepEqual(calls, ["revoke", "retire", "fixture"]);
  assert.equal(engine.lastSyncHash, "");
});

test("explicit current allow releases a block and forces a fresh hash once", () => {
  const { engine, calls, isBlocked } = fixture();
  const signal = new AbortController().signal;
  assert.equal(engine.applySyncAuthorization(signal, false, "fixture"), true);
  assert.equal(isBlocked(), false);
  assert.equal(engine.lastSyncHash, "");
  engine.lastSyncHash = "fresh";
  assert.equal(engine.applySyncAuthorization(signal, false, "fixture"), true);
  assert.equal(engine.lastSyncHash, "fresh");
  assert.deepEqual(calls, ["authorized", "authorized"]);
});

test("there is no detached global fetch authorization interceptor", () => {
  assert.doesNotMatch(enforcer, /window\.fetch|patchFetch|response\.clone\(/);
  assert.match(source, /manifest\.killSwitch !== undefined\s*&&\s*!this\.applySyncAuthorization/);
  assert.match(source, /this\.applySyncAuthorization\(\s*signal,\s*payload\.blocked,/);
});
