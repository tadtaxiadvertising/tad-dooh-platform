"use strict";

// Synthetic seed and cleanup entrypoints are local development tools, never
// production recovery actions. Refuse every configured database target before
// constructing PrismaClient or allowing the CLI to connect.
function assertLocalSeedAllowed(env) {
  const reject = (reason) => {
    throw new Error(`[seed] REFUSED (${reason}). No database connection attempted.`);
  };

  if (env.NODE_ENV !== "development" && env.NODE_ENV !== "test") {
    reject("NON_DEVELOPMENT_ENVIRONMENT");
  }
  if (env.TAD_APPROVE_LOCAL_SEED !== "YES") {
    reject("EXPLICIT_LOCAL_APPROVAL_REQUIRED");
  }

  for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
    const value = env[key];
    if (key === "DATABASE_URL" && !value) reject("DATABASE_URL_REQUIRED");
    if (value === undefined || value === "") continue;

    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      reject("UNVERIFIABLE_DATABASE_TARGET");
    }
    if (
      !["postgresql:", "postgres:"].includes(parsed.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
    ) {
      reject(key === "DIRECT_URL" ? "NON_LOCAL_DIRECT_DATABASE_TARGET" : "NON_LOCAL_DATABASE_TARGET");
    }
  }
}

module.exports = { assertLocalSeedAllowed };
