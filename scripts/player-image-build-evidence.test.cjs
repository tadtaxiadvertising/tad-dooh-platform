"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { receipt } = require("./player-image-build-evidence.cjs");
const sha = "a".repeat(40);
const id = "sha256:" + "b".repeat(64);
const metadata = { id, source: "https://github.com/tadtaxiadvertising/tad-dooh-platform", revision: sha };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tad-player-static-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "assets"));
  for (const [name, data] of [
    ["index.html", "<html></html>"], ["sw.js", "// fixture"], ["health", '{"status":"OK"}'],
    ["assets/main.js", "console.log('fixture')"],
  ]) fs.writeFileSync(path.join(dir, name), data);
  return dir;
}
test("deterministic content receipt changes if static content changes", t => {
  const dir = fixture(t);
  const a = receipt(sha, id, metadata, dir);
  assert.deepEqual(a, receipt(sha, id, metadata, dir));
  assert.equal(a.fileCount, 4);
  assert.equal(a.registryDigest, null);
  assert.equal(a.deploymentAuthorized, false);
  fs.writeFileSync(path.join(dir, "assets/main.js"), "different");
  assert.notEqual(receipt(sha, id, metadata, dir).staticTreeSha256, a.staticTreeSha256);
});
test("rejects mismatched image, source and revision metadata", t => {
  const dir = fixture(t);
  for (const change of [{ id: "sha256:" + "c".repeat(64) }, { source: "other" }, { revision: "c".repeat(40) }]) {
    assert.throws(() => receipt(sha, id, { ...metadata, ...change }, dir), /METADATA_MISMATCH/);
  }
  assert.throws(() => receipt("main", id, metadata, dir), /METADATA_MISMATCH/);
});
test("rejects absent and empty required files", t => {
  const dir = fixture(t);
  fs.unlinkSync(path.join(dir, "sw.js"));
  assert.throws(() => receipt(sha, id, metadata, dir), /REQUIRED_FILE_MISSING/);
  fs.writeFileSync(path.join(dir, "sw.js"), "");
  assert.throws(() => receipt(sha, id, metadata, dir), /REQUIRED_FILE_MISSING/);
});
test("rejects missing JS and invalid health payload", t => {
  const dir = fixture(t);
  fs.unlinkSync(path.join(dir, "assets/main.js"));
  assert.throws(() => receipt(sha, id, metadata, dir), /JS_MISSING/);
  fs.writeFileSync(path.join(dir, "assets/main.js"), "fixture");
  fs.writeFileSync(path.join(dir, "health"), '{"status":"FAIL"}');
  assert.throws(() => receipt(sha, id, metadata, dir), /HEALTH_INVALID/);
});
test("rejects symlinks instead of hashing content outside the extracted tree", t => {
  const dir = fixture(t);
  fs.symlinkSync("index.html", path.join(dir, "alias"));
  assert.throws(() => receipt(sha, id, metadata, dir), /UNSUPPORTED_ENTRY/);
});
