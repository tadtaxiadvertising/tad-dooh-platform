#!/usr/bin/env node
"use strict";

// RETIRED pending an approved evidence-retention and idempotent archival design.
// The former job incremented aggregate metrics on every run and deleted raw
// PoP/GPS evidence without a verified immutable archive or reconciliation gate.
console.error(
  "[migration] REFUSED — log cleanup is suspended pending retention controls; no database connection attempted.",
);
process.exitCode = 1;
