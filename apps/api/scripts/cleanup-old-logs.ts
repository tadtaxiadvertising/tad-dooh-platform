#!/usr/bin/env node
"use strict";

// RETIRED pending approved retention and idempotent archival controls.
// The former job incremented aggregate metrics on every run and deleted raw
// PoP/GPS evidence without a verified immutable archive or reconciliation gate.
console.error(
  "[migration] REFUSED — log cleanup suspended; no DB connection attempted.",
);
process.exitCode = 1;
