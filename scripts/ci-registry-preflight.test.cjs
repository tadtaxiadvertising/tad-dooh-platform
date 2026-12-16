"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { preflight } = require("./ci-registry-preflight.cjs");

function simulate(results) {
  const calls = [];
  const messages = [];
  const code = preflight((command, args, options) => {
    calls.push({ command, args, options });
    assert.ok(results.length, "unexpected retry or extra pull");
    return results.shift();
  }, message => messages.push(message));
  return { code, calls, messages };
}

const ok = () => ({ status: 0, stdout: "synthetic output", stderr: "" });

test("pulls exactly the two fixed images on the local socket", () => {
  const result = simulate([ok(), ok()]);
  assert.equal(result.code, 0);
  assert.deepEqual(result.calls.map(call => call.args), [
    ["--host", "unix:///var/run/docker.sock", "pull", "postgres:16"],
    ["--host", "unix:///var/run/docker.sock", "pull", "node:22-alpine"],
  ]);
  assert.ok(result.calls.every(call => call.command === "docker" &&
    call.options.shell === false && call.options.timeout === 120000));
  assert.equal(result.messages.at(-1), "TAD_REGISTRY_PREFLIGHT_PASS");
});

for (const [name, response, expected] of [
  ["rate limit", { status: 1, stderr: "HTTP 429 synthetic-private-data" }, "RATE_LIMITED"],
  ["authentication", { status: 1, stderr: "unauthorized synthetic-private-data" }, "AUTH_OR_ACCESS_DENIED"],
  ["access denied", { status: 1, stderr: "HTTP 403 synthetic-private-data" }, "AUTH_OR_ACCESS_DENIED"],
  ["timeout", { error: { code: "ETIMEDOUT" } }, "TIMEOUT"],
  ["missing CLI", { error: { code: "ENOENT" } }, "EXECUTION_FAILED"],
  ["signal", { status: null, signal: "SIGTERM" }, "EXECUTION_FAILED"],
  ["other failure", { status: 1, stderr: "synthetic-private-data" }, "PULL_FAILED"],
]) {
  test(`stops after ${name} without leaking raw output`, () => {
    const result = simulate([response]);
    assert.equal(result.code, 1);
    assert.equal(result.calls.length, 1);
    assert.deepEqual(result.messages, [`TAD_REGISTRY_PREFLIGHT postgres:16 ${expected}`]);
  });
}

test("does not report success when the second image fails", () => {
  const result = simulate([ok(), { status: 1, stderr: "unauthorized" }]);
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 2);
  assert.equal(result.messages.at(-1), "TAD_REGISTRY_PREFLIGHT node:22-alpine AUTH_OR_ACCESS_DENIED");
});
