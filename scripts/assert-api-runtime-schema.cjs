"use strict";

// This pin is the Git blob identity of the verified 52-model recovery schema.
// It is an accidental-drift guard, not a signature or proof of live DB parity.
// Update only in a separately reviewed schema rollout after target verification.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const approvedBlob = "8d08e2f66b918443d8597f48100875af4dc1c1e3";
const schemaPath = path.join(__dirname, "../apps/api/prisma/schema.prisma");

function schemaBlobId(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new TypeError("Expected schema bytes");
  return createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
}

function assertRuntimeSchema(bytes) {
  if (schemaBlobId(bytes) !== approvedBlob) {
    throw new Error("API_RUNTIME_SCHEMA_DRIFT: separately reviewed rollout required (#217)");
  }
}

if (require.main === module) {
  try {
    assertRuntimeSchema(fs.readFileSync(schemaPath));
    console.log("API_RUNTIME_SCHEMA_PIN_MATCH");
  } catch {
    console.error("API_RUNTIME_SCHEMA_DRIFT: schema missing or differs from reviewed pin (#217)");
    process.exitCode = 1;
  }
}

module.exports = { schemaBlobId, assertRuntimeSchema };
