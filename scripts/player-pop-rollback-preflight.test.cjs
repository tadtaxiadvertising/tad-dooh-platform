const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { classify } = require("./player-pop-rollback-preflight.cjs");
const script = path.join(__dirname, "player-pop-rollback-preflight.cjs");
const storage = "apps/player/src/playback-queue-storage.ts";
const queue = "apps/player/src/playback-queue.ts";
const baseline = {
  [storage]: "f31e8f6fc946d555cf9ed717df0c7669c26b8509",
  [queue]: "f12ccc729f7ea6bf432c0de6abce50e5c2ddd87e",
};
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

test("exact reviewed source matches; missing and changed blobs fail closed", () => {
  assert.equal(classify(baseline), "SOURCE_COMPATIBILITY_MATCH");
  assert.equal(classify({ [storage]: baseline[storage] }), "BLOCK_UNREVIEWED_SOURCE");
  assert.equal(classify({ ...baseline, [queue]: "0".repeat(40) }), "BLOCK_UNREVIEWED_SOURCE");
  assert.equal(classify({ ...baseline, [storage]: "0".repeat(40) }), "BLOCK_UNREVIEWED_SOURCE");
});
test("known legacy revision is blocked using actual Git objects", () => {
  const result = run("f0890708f7b048d073b781cda981c883a70321cb");
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).result, "BLOCK_LEGACY_STORAGE");
});
test("retired queue with known read failure is blocked using actual Git objects", () => {
  const result = run("3a86eb0cf116c5580e55ec5656ae0dcb1b99b1e3");
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.result, "BLOCK_RETIRED_READ_FAILURE_QUEUE");
  assert.equal(report.deploymentAuthorized, false);
});
test("reviewed recovery revision matches but never grants deployment authority", () => {
  const result = run("7c8793561f6ba50c178871b6666613ae0e1414c2");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.blobs, baseline);
  assert.equal(report.result, "SOURCE_COMPATIBILITY_MATCH");
  assert.equal(report.deploymentAuthorized, false);
});
test("mutable refs, abbreviated hashes, option injection and extra arguments fail", () => {
  for (const args of [[], ["main"], ["f089070"], ["--help"], ["0".repeat(40), "extra"]]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /BLOCK_INVALID_INPUT/);
  }
});
test("missing commit fails closed", () => {
  const result = run("0".repeat(40));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /BLOCK_MISSING_COMMIT_OR_SOURCE/);
});
