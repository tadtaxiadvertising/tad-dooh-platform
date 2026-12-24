/**
 * Retired legacy bulk identity synchronization.
 *
 * Email matching and a shared bootstrap credential are not proof of
 * ownership. Preserve this entrypoint to fail closed for old runbooks.
 * Do not read credentials, connect to a database or invoke Auth admin APIs.
 */
console.error(
  "Legacy Auth sync is retired. Use individually verified identity reconciliation.",
);
process.exitCode = 1;
