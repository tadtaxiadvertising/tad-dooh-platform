"use strict";

// Hosted CI only: exercise the real Docker CLI and metadata templates on a
// disposable local fixture, never on the production host or a GHCR API image.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { verify, containerFormat, imageFormat } = require("./check-api-image-provenance.cjs");

const marker = "TAD_API_DOCKER_METADATA_FIXTURE_PASS";
// Stage names are fixed strings, never provider/daemon output or input values.
let stage = "HOSTED_CI_GUARD";
function docker(args) {
  return execFileSync("docker", ["--host", "unix:///var/run/docker.sock", ...args], {
    encoding: "utf8",
    timeout: 15000,
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function fields(kind, format, id) {
  return docker([kind, "inspect", "--format", format, "--", id]).split("\n").map(JSON.parse);
}
function run() {
  if (process.argv.length !== 3 || process.argv[2] !== "--hosted-ci-fixture" ||
      process.env.GITHUB_ACTIONS !== "true" ||
      process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      process.env.RUNNER_OS !== "Linux") {
    throw new Error("HOSTED_CI_REQUIRED");
  }
  const name = "tad-api-metadata-fixture-" + randomUUID();
  const sha = "a".repeat(40);
  const digest = "sha256:" + "b".repeat(64);
  let id;
  try {
    // postgres:16 is already pulled by the preceding disposable billing
    // fixture. Never pull or build anything here; run only a short sleep.
    stage = "CREATE";
    id = docker(["create", "--pull=never", "--name", name,
      "--network", "none", "--read-only", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", "--user", "65534:65534",
      "--entrypoint", "/bin/sleep", "postgres:16", "90"]);
    stage = "VALIDATE_CREATED_ID";
    assert.match(id, /^[0-9a-f]{64}$/);
    stage = "VERIFY_INITIAL_STOPPED";
    assert.equal(verify(id, sha, digest), "CONTAINER_NOT_RUNNING");
    stage = "START";
    docker(["start", id]);
    stage = "VERIFY_FOREIGN_REFERENCE";
    assert.equal(verify(id, sha, digest), "CONTAINER_REFERENCE_MISMATCH");
    stage = "READ_CONTAINER_FIELDS";
    const first = fields("container", containerFormat, id);
    stage = "VALIDATE_CONTAINER_FIELDS";
    assert.equal(first.length, 6);
    assert.match(first[0], /^sha256:[0-9a-f]{64}$/);
    assert.equal(first[1], "postgres:16");
    assert.equal(first[2], true);
    assert.equal(first[3], id);
    assert.match(first[4], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/);
    assert.ok(Number.isFinite(Date.parse(first[4])));
    assert.equal(first[5], "65534:65534");
    stage = "READ_IMAGE_FIELDS";
    const metadata = fields("image", imageFormat, first[0]);
    stage = "VALIDATE_IMAGE_FIELDS";
    assert.equal(metadata.length, 5);
    assert.equal(metadata[0], first[0]);
    assert.ok(metadata[1] === null || Array.isArray(metadata[1]));
    assert.ok(metadata.slice(2).every(v => typeof v === "string" || v === null));
    stage = "RECHECK_CONTAINER_FIELDS";
    assert.deepEqual(fields("container", containerFormat, id), first);
    stage = "STOP";
    docker(["stop", "--time", "1", id]);
    stage = "VERIFY_FINAL_STOPPED";
    assert.equal(verify(id, sha, digest), "CONTAINER_NOT_RUNNING");
  } finally {
    // Remove only the uniquely named disposable fixture, never a service.
    if (id && /^[0-9a-f]{64}$/.test(id)) {
      try {
        docker(["rm", "-f", "-v", id]);
      } catch {
        // Preserve the primary failed stage if cleanup also fails.
        console.error("TAD_API_DOCKER_METADATA_FIXTURE_CLEANUP_FAIL");
        process.exitCode = 1;
      }
    }
  }
  stage = "VERIFY_REMOVED";
  assert.equal(verify(name, sha, digest), "CONTAINER_METADATA_UNAVAILABLE");
  if (process.exitCode) throw new Error("CLEANUP_FAILED");
  console.log(marker);
}
try {
  run();
} catch {
  console.error("TAD_API_DOCKER_METADATA_FIXTURE_FAIL stage=" + stage);
  process.exitCode = 1;
}
