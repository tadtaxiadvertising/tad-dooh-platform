"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { verify, imageFormat } = require("./check-api-image-provenance.cjs");

const sha = "a".repeat(40);
const digest = "sha256:" + "b".repeat(64);
const imageId = "sha256:" + "c".repeat(64);
const ref = "ghcr.io/tadtaxiadvertising/tad-dooh-platform-api@" + digest;
const source = "https://github.com/tadtaxiadvertising/tad-dooh-platform";
const containerId = "e".repeat(64);
const startedAt = "2026-12-15T22:00:00.123456789Z";
const container = [imageId, ref, true, containerId, startedAt, "nestjs"];
const image = [imageId, [ref], source, sha, "nestjs"];
const encode = fields => fields.map(field => JSON.stringify(field)).join("\n") + "\n";

function fixture(responses) {
  const calls = [];
  return {
    calls,
    inspect(args) {
      calls.push(args);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return typeof next === "string" ? next : encode(next);
    },
  };
}

test("checks local running image identity without pulling or reading environment", () => {
  const f = fixture([container, image, container]);
  assert.equal(verify("api-fixture", sha, digest, f.inspect), "TAD_API_LOCAL_IMAGE_IDENTITY_PASS");
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls.map(c => c.slice(0, 2)), [
    ["container", "inspect"], ["image", "inspect"], ["container", "inspect"],
  ]);
  assert.equal(f.calls[1].at(-1), imageId);
  assert.ok(f.calls.every(c => c.includes("--format") && c.includes("--")));
  assert.ok(f.calls.every(c => !c.join(" ").includes(".Env")));
});

test("rejects invalid arguments before contacting Docker", () => {
  const f = fixture([]);
  for (const args of [
    ["--help", sha, digest], ["api", sha + "\n", digest],
    ["api", sha, "latest"], ["api", sha, "sha256:" + "G".repeat(64)],
  ]) {
    assert.equal(verify(...args, f.inspect), "INVALID_INPUT");
  }
  assert.equal(f.calls.length, 0);
});

test("rejects stale, stopped, mutable and foreign image metadata", () => {
  for (const [responses, expected] of [
    [[["bad", ...container.slice(1)]], "INVALID_IMAGE_ID"],
    [[[imageId, ref, false, ...container.slice(3)]], "CONTAINER_NOT_RUNNING"],
    [[[imageId, "api:latest", ...container.slice(2)]], "CONTAINER_REFERENCE_MISMATCH"],
    [[container, ["sha256:" + "d".repeat(64), [ref], source, sha, "nestjs"]], "IMAGE_ID_MISMATCH"],
    [[container, [imageId, ["other@" + digest], source, sha, "nestjs"]], "REPOSITORY_DIGEST_MISMATCH"],
    [[container, [imageId, [ref], "other", sha, "nestjs"]], "SOURCE_LABEL_MISMATCH"],
    [[container, [imageId, [ref], source, "d".repeat(40), "nestjs"]], "REVISION_LABEL_MISMATCH"],
    [[container, [imageId, [ref], source, sha, "root"]], "IMAGE_USER_MISMATCH"],
    [[container, image, [imageId, ref, false, ...container.slice(3)]], "CONTAINER_CHANGED"],
  ]) {
    const f = fixture(responses);
    assert.equal(verify("api", sha, digest, f.inspect), expected);
  }
});

test("fails closed without disclosing Docker errors or malformed payloads", () => {
  for (const [responses, expected] of [
    [[new Error("synthetic-private-value")], "CONTAINER_METADATA_UNAVAILABLE"],
    [["malformed synthetic-private-value"], "CONTAINER_METADATA_UNAVAILABLE"],
    [[container, new Error("synthetic-private-value")], "IMAGE_METADATA_UNAVAILABLE"],
    [[container, image, "malformed"], "CONTAINER_CHANGED"],
  ]) {
    const f = fixture(responses);
    const result = verify("api", sha, digest, f.inspect);
    assert.equal(result, expected);
    assert.ok(!result.includes("synthetic-private-value"));
  }
});

test("rejects runtime user overrides and malformed container identity", () => {
  for (const [fields, expected] of [
    [[...container.slice(0, 5), "root"], "CONTAINER_USER_MISMATCH"],
    [[...container.slice(0, 5), ""], "CONTAINER_USER_MISMATCH"],
    [[...container.slice(0, 3), "invalid", startedAt, "nestjs"], "INVALID_CONTAINER_IDENTITY"],
    [[...container.slice(0, 4), "not-a-timestamp", "nestjs"], "INVALID_CONTAINER_IDENTITY"],
    [[...container.slice(0, 4), "0001-01-01T00:00:00Z", "nestjs"], "INVALID_CONTAINER_IDENTITY"],
  ]) {
    const f = fixture([fields]);
    assert.equal(verify("api", sha, digest, f.inspect), expected);
    assert.equal(f.calls.length, 1);
  }
});

test("detects container replacement and restart even on the same image", () => {
  for (const changed of [
    [...container.slice(0, 3), "f".repeat(64), startedAt, "nestjs"],
    [...container.slice(0, 4), "2026-12-15T22:00:01.123456789Z", "nestjs"],
    [...container.slice(0, 5), "root"],
  ]) {
    const f = fixture([container, image, changed]);
    assert.equal(verify("api", sha, digest, f.inspect), "CONTAINER_CHANGED");
  }
});

test("handles absent OCI labels without treating unlabeled images as trusted", () => {
  for (const label of ["org.opencontainers.image.source", "org.opencontainers.image.revision"]) {
    assert.ok(imageFormat.includes(
      '{{if .Config.Labels}}{{json (index .Config.Labels "' + label + '")}}{{else}}null{{end}}',
    ));
  }
  for (const absent of [null, ""]) {
    const missingSource = fixture([container, [imageId, [ref], absent, sha, "nestjs"]]);
    assert.equal(verify("api", sha, digest, missingSource.inspect), "SOURCE_LABEL_MISMATCH");
    const missingRevision = fixture([container, [imageId, [ref], source, absent, "nestjs"]]);
    assert.equal(verify("api", sha, digest, missingRevision.inspect), "REVISION_LABEL_MISMATCH");
  }
});
