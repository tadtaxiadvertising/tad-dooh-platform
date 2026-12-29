#!/usr/bin/env node
"use strict";

// RETIRED — historical purge-db used TRUNCATE ... CASCADE against business,
// financial, device and evidence tables without validating its database target.
// Preserve the original implementation in Git history for forensic review.
console.error(
  "[migration] REFUSED — purge-db retired; no DB connection attempted.",
);
process.exitCode = 1;
