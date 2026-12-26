// Conservative source compatibility check, NOT deployment authorization.
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
// Exact sources exercised in #1073/#1074 and the read-failure rehearsal in #1094.
// Any change requires fresh compatibility evidence, not a bypass.
const expected = Object.freeze({
  "apps/player/src/playback-queue-storage.ts": "f31e8f6fc946d555cf9ed717df0c7669c26b8509",
  "apps/player/src/playback-queue.ts": "f12ccc729f7ea6bf432c0de6abce50e5c2ddd87e",
});
const legacyStorage = "041979d04407f4532f91be64afd04153f3ca5c12";
const retiredQueue = "356f14dd3a8ffd4ad363e05d8f05e91e724d8d5a";

function classify(blobs) {
  if (blobs["apps/player/src/playback-queue-storage.ts"] === legacyStorage) {
    return "BLOCK_LEGACY_STORAGE";
  }
  if (blobs["apps/player/src/playback-queue-storage.ts"] === expected["apps/player/src/playback-queue-storage.ts"] &&
      blobs["apps/player/src/playback-queue.ts"] === retiredQueue) {
    return "BLOCK_RETIRED_READ_FAILURE_QUEUE";
  }
  return Object.entries(expected).every(([file, hash]) => blobs[file] === hash)
    ? "SOURCE_COMPATIBILITY_MATCH"
    : "BLOCK_UNREVIEWED_SOURCE";
}

function main(args) {
  if (args.length !== 1 || !/^[0-9a-f]{40}$/.test(args[0])) {
    console.error("BLOCK_INVALID_INPUT: provide one full lowercase Git commit SHA");
    return 2;
  }
  const revision = args[0];
  const git = (...argv) => execFileSync("git", argv, {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
  }).trim();
  let blobs;
  try {
    if (git("rev-parse", "--verify", revision + "^{commit}") !== revision) {
      throw new Error("Not the exact commit");
    }
    blobs = Object.fromEntries(Object.keys(expected).map(file =>
      [file, git("rev-parse", "--verify", revision + ":" + file)]));
  } catch {
    console.error("BLOCK_MISSING_COMMIT_OR_SOURCE: " + revision);
    return 1;
  }
  const result = classify(blobs);
  console.log(JSON.stringify({ revision, blobs, result, deploymentAuthorized: false }));
  return result === "SOURCE_COMPATIBILITY_MATCH" ? 0 : 1;
}

module.exports = { classify };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
