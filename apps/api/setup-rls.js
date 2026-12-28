#!/usr/bin/env node
"use strict";

// RETIRED — historical script granted anonymous telemetry inserts and
// authenticated reads with USING (true), not an administrator predicate.
// Preserve the original implementation in Git history for forensic review.
console.error("[migration] REFUSED — legacy RLS bootstrap is retired; no database connection attempted.");
process.exitCode = 1;
