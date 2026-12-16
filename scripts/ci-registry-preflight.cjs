"use strict";

// Manual diagnostic only; use on a disposable, authorized Linux runner.
const { spawnSync } = require("node:child_process");
const images = ["postgres:16", "node:22-alpine"];

function classify(result) {
  if (result.error?.code === "ETIMEDOUT") return "TIMEOUT";
  if (result.error || result.signal || !Number.isInteger(result.status)) {
    return "EXECUTION_FAILED";
  }
  if (result.status === 0) return "OK";
  const output = `${result.stdout || ""}\n${result.stderr || ""}`;
  if (/\b429\b|toomanyrequests|too many requests|too many failed login/i.test(output)) {
    return "RATE_LIMITED";
  }
  if (/\b(?:401|403)\b|unauthorized|incorrect username or password|denied|authentication required/i.test(output)) {
    return "AUTH_OR_ACCESS_DENIED";
  }
  return "PULL_FAILED";
}

function preflight(run = spawnSync, report = console.log) {
  for (const image of images) {
    const result = run("docker", ["--host", "unix:///var/run/docker.sock", "pull", image], {
      encoding: "utf8", timeout: 120000, maxBuffer: 1024 * 1024,
      shell: false, stdio: ["ignore", "pipe", "pipe"],
    });
    const status = classify(result);
    // Never print raw registry output, command environment or credential data.
    report(`TAD_REGISTRY_PREFLIGHT ${image} ${status}`);
    if (status !== "OK") return 1;
  }
  report("TAD_REGISTRY_PREFLIGHT_PASS");
  return 0;
}

if (require.main === module) {
  if (process.platform !== "linux" || process.argv.length !== 3 ||
      process.argv[2] !== "--isolated-runner") {
    console.error("Refused: use --isolated-runner on an authorized disposable Linux runner");
    process.exitCode = 2;
  } else {
    try {
      process.exitCode = preflight();
    } catch {
      console.error("TAD_REGISTRY_PREFLIGHT EXECUTION_FAILED");
      process.exitCode = 1;
    }
  }
}

module.exports = { preflight };
