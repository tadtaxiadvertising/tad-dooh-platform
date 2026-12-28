#!/usr/bin/env node
"use strict";

// RETIRED — this unversioned manual schema mutator must be replaced by a
// reviewed EXPAND -> MIGRATE -> CONTRACT migration with rollback evidence.
// Preserve the original implementation in Git history for forensic review.
console.error(
  "[migration] REFUSED — prisma/fix-schema retired; use reviewed migrations only.",
);
process.exitCode = 1;
