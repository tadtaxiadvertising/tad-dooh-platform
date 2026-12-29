#!/usr/bin/env node
"use strict";

// RETIRED — payroll schema changes must ship through reviewed, versioned
// migrations, not ad-hoc scratch scripts against a potentially shared database.
console.error(
  "[migration] REFUSED — scratch payroll DDL retired; use reviewed migrations only.",
);
process.exitCode = 1;
