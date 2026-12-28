#!/usr/bin/env node
"use strict";

// RETIRED — this historical RBAC QA loop performed unscoped DELETE statements
// across financial, identity, PoP, telemetry and commercial tables, then seeded
// accounts and contacted the configured Supabase Auth project. It is not a
// safe test harness and must never be executed against shared environments.
// Preserve the original implementation in Git history for forensic review.
console.error(
  "[migration] REFUSED — rbac-qa-loop is retired; no database or provider connection attempted.",
);
process.exitCode = 1;
