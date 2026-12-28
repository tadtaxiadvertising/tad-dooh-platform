#!/usr/bin/env node
"use strict";

// RETIRED — historical deep_clean deleted all playback, GPS, heartbeat and
// device-command history, then reset pilot device state without target checks.
// Preserve the original implementation in Git history for forensic review.
console.error("[migration] REFUSED — deep_clean is retired; no database connection attempted.");
process.exitCode = 1;
