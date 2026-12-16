import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

// Exercise the actual PlaylistEngine class with controlled media/cache I/O.
// No Vite runtime, browser, network, or production data is required.
const source = readFileSync(new URL("../../src/playlist-engine.ts", import.meta.url), "utf8")
  .replace(/^import[\s\S]*?from "[^"]+";\n/gm, "")
  .replace("export class PlaylistEngine", "class PlaylistEngine");
const javascript = stripTypeScriptTypes(source);
const Engine = new Function("window", "console", "env", javascript + "\nreturn PlaylistEngine;")(
  { tadKillSwitchActive: false }, { log() {}, warn() {}, error() {} }, {},
);

function deferred() {
  let resolve;
  const promise = new Promise((ok) => { resolve = ok; });
  return { promise, resolve };
}
const asset = (id) => ({ id, url: "https://fixture.invalid/" + id, duration: 30 });

function fixture(getVideoSource, play = async () => {}) {
  const proofs = [];
  const played = [];
  const engine = new Engine(
    { async saveToQueue(event) { proofs.push(event.video_id); } },
    { getVideoSource },
  );
  const video = {
    src: "", poster: "", muted: false,
    play() { played.push(this.src); return play(); },
  };
  // Avoid real timers and UI in the adapter; retain actual setPlaylist/playNext.
  Object.assign(engine, {
    videoElement: video, deviceId: "fixture",
    startWatchdog() {}, clearWatchdog() {},
  });
  return { engine, video, proofs, played };
}

test("empty playlist invalidates old source resolution and clears internal assets", async () => {
  const gate = deferred();
  const { engine, video, proofs, played } = fixture(() => gate.promise);
  const old = engine.setPlaylist([asset("old")]);
  assert.equal(await engine.setPlaylist([]), true);
  gate.resolve("blob:old");
  assert.equal(await old, false);
  assert.equal(video.src, "");
  assert.equal(engine.getPlaylistLength(), 0);
  assert.deepEqual(proofs, []);
  assert.deepEqual(played, []);
});

test("new playlist cannot be replaced by a late old source", async () => {
  const gate = deferred();
  const { engine, video, proofs } = fixture((a) =>
    a.id === "old" ? gate.promise : Promise.resolve("blob:new"));
  const old = engine.setPlaylist([asset("old")]);
  assert.equal(await engine.setPlaylist([asset("new")]), true);
  gate.resolve("blob:old");
  assert.equal(await old, false);
  assert.equal(video.src, "blob:new");
  assert.deepEqual(proofs, ["new"]);
});

test("late play success after clearing does not emit a start proof", async () => {
  const gate = deferred();
  const { engine, video, proofs } = fixture(async () => "blob:old", () => gate.promise);
  const old = engine.setPlaylist([asset("old")]);
  await Promise.resolve();
  await engine.setPlaylist([]);
  gate.resolve();
  assert.equal(await old, false);
  assert.equal(video.src, "");
  assert.deepEqual(proofs, []);
});

test("CDN fallback plays but cannot confirm the offline handoff", async () => {
  const { engine, proofs, played } = fixture(async () => { throw Error("cache miss"); });
  assert.equal(await engine.setPlaylist([asset("cdn")]), false);
  assert.deepEqual(proofs, ["cdn"]);
  assert.deepEqual(played, ["https://fixture.invalid/cdn"]);
});

test("cached source and actual play success confirm handoff", async () => {
  const { engine, proofs } = fixture(async () => "blob:valid");
  assert.equal(await engine.setPlaylist([asset("valid")]), true);
  assert.deepEqual(proofs, ["valid"]);
});

test("session invalidation before source readiness prevents playback and proof", async () => {
  const gate = deferred();
  const controller = new AbortController();
  const { engine, played, proofs } = fixture(() => gate.promise);
  const pending = engine.setPlaylist([asset("cancel")], [], controller.signal);
  controller.abort();
  gate.resolve("blob:cancel");
  assert.equal(await pending, false);
  assert.deepEqual(played, []);
  assert.deepEqual(proofs, []);
});
