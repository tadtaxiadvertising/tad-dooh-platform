"use strict";

// Receipt for an isolated, observed build. Not a registry or deployment attestation.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const SOURCE = "https://github.com/tadtaxiadvertising/tad-dooh-platform";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
function receipt(revision, imageId, metadata, directory) {
  if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision) ||
      typeof imageId !== "string" || !/^sha256:[0-9a-f]{64}$/.test(imageId) ||
      metadata?.id !== imageId || metadata.source !== SOURCE ||
      metadata.revision !== revision) {
    throw new Error("PLAYER_IMAGE_METADATA_MISMATCH");
  }
  const entries = [];
  function walk(relative) {
    const absolute = path.join(directory, relative);
    for (const name of fs.readdirSync(absolute).sort()) {
      const child = path.join(relative, name);
      const file = path.join(directory, child);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) walk(child);
      else if (stat.isFile()) {
        const data = fs.readFileSync(file);
        entries.push({ path: child.split(path.sep).join("/"), bytes: data.length, sha256: hash(data) });
      } else throw new Error("PLAYER_STATIC_TREE_UNSUPPORTED_ENTRY");
    }
  }
  if (!fs.lstatSync(directory).isDirectory()) throw new Error("PLAYER_STATIC_TREE_INVALID_ROOT");
  walk("");
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  for (const name of ["index.html", "sw.js", "health"]) {
    if (!entries.some(entry => entry.path === name && entry.bytes > 0)) {
      throw new Error("PLAYER_STATIC_TREE_REQUIRED_FILE_MISSING");
    }
  }
  if (!entries.some(entry => /^assets\/.+\.js$/.test(entry.path) && entry.bytes > 0)) {
    throw new Error("PLAYER_STATIC_TREE_JS_MISSING");
  }
  if (JSON.parse(fs.readFileSync(path.join(directory, "health"), "utf8")).status !== "OK") {
    throw new Error("PLAYER_STATIC_HEALTH_INVALID");
  }
  return {
    schemaVersion: 1,
    kind: "isolated-player-build-evidence",
    source: SOURCE,
    revision,
    localImageId: imageId,
    staticTreeSha256: hash(JSON.stringify(entries)),
    fileCount: entries.length,
    totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    fixtureBuild: true,
    registryDigest: null,
    deploymentAuthorized: false,
  };
}
module.exports = { receipt };
if (require.main === module) {
  try {
    const [revision, iidFile, metadataFile, directory] = process.argv.slice(2);
    if (process.argv.length !== 6) throw new Error("INVALID_ARGUMENT_COUNT");
    const evidence = receipt(revision, fs.readFileSync(iidFile, "utf8").trim(),
      JSON.parse(fs.readFileSync(metadataFile, "utf8")), directory);
    console.log(JSON.stringify(evidence, null, 2));
  } catch {
    // Never echo arbitrary Docker metadata, paths, file contents or environment.
    console.error("TAD_PLAYER_BUILD_EVIDENCE_FAIL");
    process.exitCode = 1;
  }
}
