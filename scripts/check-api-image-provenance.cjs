"use strict";

// Local Docker metadata only. Never pull, run, exec, deploy or inspect Env.
// This check corroborates identity, not cryptographic attestations or release approval.
const { execFileSync } = require("node:child_process");

const REPOSITORY = "ghcr.io/tadtaxiadvertising/tad-dooh-platform-api";
const SOURCE = "https://github.com/tadtaxiadvertising/tad-dooh-platform";
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const shaPattern = /^[0-9a-f]{40}$/;
const containerPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const containerFormat = '{{json .Image}}\n{{json .Config.Image}}\n{{json .State.Running}}';
const imageFormat = '{{json .Id}}\n{{json .RepoDigests}}\n{{json (index .Config.Labels "org.opencontainers.image.source")}}\n{{json (index .Config.Labels "org.opencontainers.image.revision")}}\n{{json .Config.User}}';

function docker(args) {
  return execFileSync("docker", ["--host", "unix:///var/run/docker.sock", ...args], {
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 65536,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readFields(inspect, args, count) {
  try {
    const lines = inspect(args).trim().split("\n");
    if (lines.length !== count) return null;
    return lines.map(line => JSON.parse(line));
  } catch {
    // Do not forward Docker output, raw exceptions or configuration.
    return null;
  }
}

function verify(container, sha, digest, inspect = docker) {
  if (typeof container !== "string" || !containerPattern.test(container) || /[^a-zA-Z0-9_.-]/.test(container) ||
      typeof sha !== "string" || sha.length !== 40 || !shaPattern.test(sha) ||
      typeof digest !== "string" || digest.length !== 71 || !digestPattern.test(digest)) {
    return "INVALID_INPUT";
  }
  const expected = REPOSITORY + "@" + digest;
  const running = readFields(inspect, [
    "container", "inspect", "--format", containerFormat, "--", container,
  ], 3);
  if (!running) return "CONTAINER_METADATA_UNAVAILABLE";
  const [imageId, configuredRef, isRunning] = running;
  if (isRunning !== true) return "CONTAINER_NOT_RUNNING";
  if (configuredRef !== expected) return "CONTAINER_REFERENCE_MISMATCH";
  if (typeof imageId !== "string" || imageId.length !== 71 || !digestPattern.test(imageId)) return "INVALID_IMAGE_ID";
  const metadata = readFields(inspect, [
    "image", "inspect", "--format", imageFormat, "--", imageId,
  ], 5);
  if (!metadata) return "IMAGE_METADATA_UNAVAILABLE";
  const [actualId, repoDigests, source, revision, user] = metadata;
  if (actualId !== imageId) return "IMAGE_ID_MISMATCH";
  if (!Array.isArray(repoDigests) || !repoDigests.every(v => typeof v === "string") ||
      !repoDigests.includes(expected)) return "REPOSITORY_DIGEST_MISMATCH";
  if (source !== SOURCE) return "SOURCE_LABEL_MISMATCH";
  if (revision !== sha) return "REVISION_LABEL_MISMATCH";
  if (user !== "nestjs") return "IMAGE_USER_MISMATCH";
  // A second read detects replacement/stopping during inspection.
  const final = readFields(inspect, [
    "container", "inspect", "--format", containerFormat, "--", container,
  ], 3);
  if (!final || final[0] !== imageId || final[1] !== expected || final[2] !== true) {
    return "CONTAINER_CHANGED";
  }
  return "TAD_API_LOCAL_IMAGE_IDENTITY_PASS";
}

module.exports = { verify };

if (require.main === module) {
  const args = process.argv.slice(2);
  const result = args.length === 3 ? verify(...args) : "INVALID_INPUT";
  if (result === "TAD_API_LOCAL_IMAGE_IDENTITY_PASS") {
    console.log(result);
  } else {
    console.error(result);
    process.exitCode = 1;
  }
}
