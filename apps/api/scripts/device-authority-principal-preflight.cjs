// Private operator diagnostic only. No bootstrap, DDL, user rows or raw logs.
const { fork } = require("node:child_process");
const relations = Object.freeze([
  "public.auth_subject_registry",
  "public.device_credential_authority",
  "public.device_first_key_approval",
  "public.device_first_key_receipt",
  "public.device_possession_challenge",
  "public.device_rotation_approval",
  "public.device_rotation_receipt",
  "public.devices",
  "public.drivers",
  "public.users",
]);
const roleFlags = ["bypass_rls","superuser","create_role","create_database","schema_create"];
const relationFlags = ["rls_enabled","rls_forced","rls_active","owner_or_inherited_owner",
  "can_select","can_insert","can_update","can_delete","can_truncate","can_trigger",
  "can_select_column","can_insert_column","can_update_column"];
function buildReport(rows) {
  if (!Array.isArray(rows) || rows.length !== relations.length) {
    throw new Error("PRINCIPAL_EVIDENCE_INCOMPLETE");
  }
  const first = rows[0];
  const rolePattern = /^[A-Za-z0-9_.-]{1,63}$/;
  for (const field of ["effective_role","session_role"]) {
    if (typeof first[field] !== "string" || !rolePattern.test(first[field])) {
      throw new Error("PRINCIPAL_EVIDENCE_INVALID");
    }
  }
  for (const flag of roleFlags) {
    if (typeof first[flag] !== "boolean") throw new Error("PRINCIPAL_EVIDENCE_INVALID");
  }
  const seen = new Set();
  const evidence = rows.map(row => {
    if (!row || !relations.includes(row.relation) || seen.has(row.relation) ||
        row.effective_role !== first.effective_role ||
        row.session_role !== first.session_role ||
        roleFlags.some(flag => row[flag] !== first[flag]) ||
        typeof row.present !== "boolean") {
      throw new Error("PRINCIPAL_EVIDENCE_INVALID");
    }
    seen.add(row.relation);
    const clean = {relation:row.relation,present:row.present};
    for (const flag of relationFlags) {
      if (row.present ? typeof row[flag] !== "boolean" : row[flag] !== null) {
        throw new Error("PRINCIPAL_EVIDENCE_INVALID");
      }
      clean[flag] = row[flag];
    }
    return clean;
  });
  return {
    status:"CATALOG_EVIDENCE_ONLY",
    channel:"configured-prisma-service-separate-process",
    deploymentAuthorized:false,
    effective_role:first.effective_role,
    session_role:first.session_role,
    ...Object.fromEntries(roleFlags.map(flag => [flag,first[flag]])),
    relations:evidence.sort((a,b) => a.relation.localeCompare(b.relation)),
  };
}
async function collectEvidence(client) {
  // Static tagged query. No caller-controlled relation names or SQL.
  const rows = await client.$queryRaw`
WITH targets(name) AS (
  VALUES ('public.auth_subject_registry'),
         ('public.device_credential_authority'),
         ('public.device_first_key_approval'),
         ('public.device_first_key_receipt'),
         ('public.device_possession_challenge'),
         ('public.device_rotation_approval'),
         ('public.device_rotation_receipt'),
         ('public.devices'), ('public.drivers'), ('public.users')
), principal AS (
  SELECT oid, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
  FROM pg_catalog.pg_roles WHERE rolname=current_user
)
SELECT current_user::text AS effective_role,
       session_user::text AS session_role,
       p.rolbypassrls AS bypass_rls,
       p.rolsuper AS superuser,
       p.rolcreaterole AS create_role,
       p.rolcreatedb AS create_database,
       pg_catalog.has_schema_privilege(p.oid,'public','CREATE') AS schema_create,
       t.name AS relation,
       c.oid IS NOT NULL AS present,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       CASE WHEN c.oid IS NOT NULL THEN pg_catalog.row_security_active(c.oid) END AS rls_active,
       pg_catalog.pg_has_role(p.oid,c.relowner,'USAGE') AS owner_or_inherited_owner,
       pg_catalog.has_table_privilege(p.oid,c.oid,'SELECT') AS can_select,
       pg_catalog.has_table_privilege(p.oid,c.oid,'INSERT') AS can_insert,
       pg_catalog.has_table_privilege(p.oid,c.oid,'UPDATE') AS can_update,
       pg_catalog.has_table_privilege(p.oid,c.oid,'DELETE') AS can_delete,
       pg_catalog.has_table_privilege(p.oid,c.oid,'TRUNCATE') AS can_truncate,
       pg_catalog.has_table_privilege(p.oid,c.oid,'TRIGGER') AS can_trigger,
       pg_catalog.has_any_column_privilege(p.oid,c.oid,'SELECT') AS can_select_column,
       pg_catalog.has_any_column_privilege(p.oid,c.oid,'INSERT') AS can_insert_column,
       pg_catalog.has_any_column_privilege(p.oid,c.oid,'UPDATE') AS can_update_column
FROM targets t
LEFT JOIN pg_catalog.pg_class c ON c.oid=pg_catalog.to_regclass(t.name)
CROSS JOIN principal p
ORDER BY t.name
`;
  return buildReport(rows);
}
async function childMain() {
  if (!process.send || !process.env.DATABASE_URL) {
    process.exitCode = 1;
    return;
  }
  let client;
  let report;
  try {
    // Use the compiled service's actual constructor and connection config.
    // Do not invoke onModuleInit, Nest bootstrap, migrations or cron.
    const { PrismaService } = require("../dist/modules/prisma/prisma.service.js");
    client = new PrismaService();
    report = await collectEvidence(client);
  } catch {
    process.exitCode = 1;
  } finally {
    if (client) {
      try { await client.$disconnect(); }
      catch { process.exitCode = 1; }
    }
  }
  if (process.exitCode !== 1 && report) {
    await new Promise((resolve,reject) => process.send(report, error => error ? reject(error) : resolve()));
  }
  process.disconnect();
}
function operatorMain() {
  if (process.argv.length !== 3 || process.argv[2] !== "--operator-read-only") {
    console.error("USAGE: node scripts/device-authority-principal-preflight.cjs --operator-read-only");
    process.exitCode = 2;
    return;
  }
  // Never forward Prisma/Nest diagnostics that might contain connection details.
  // A failed query or native crash is an explicit UNVERIFIED result, not success.
  const child = fork(__filename, ["--internal-child"], {
    execArgv:[],stdio:["ignore","ignore","ignore","ipc"],
  });
  let report;
  let timedOut = false;
  let spawnFailed = false;
  child.on("message", message => { report = message; });
  child.on("error", () => { spawnFailed = true; });
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 25_000);
  child.on("close", (code,signal) => {
    clearTimeout(timer);
    if (!timedOut && !spawnFailed && code === 0 && report?.status === "CATALOG_EVIDENCE_ONLY") {
      // Revalidate IPC content and print only the explicit allowlisted shape.
      try {
        const rows = report.relations.map(row => ({
          ...row,effective_role:report.effective_role,session_role:report.session_role,
          ...Object.fromEntries(roleFlags.map(flag => [flag,report[flag]])),
        }));
        console.log(JSON.stringify(buildReport(rows)));
        return;
      } catch { /* report unavailable below */ }
    }
    console.log(JSON.stringify({
      status:"UNVERIFIED",deploymentAuthorized:false,
      reason:timedOut?"TIMEOUT":spawnFailed?"SPAWN_FAILED":signal?"CHILD_SIGNAL":"EVIDENCE_UNAVAILABLE",
      exitCode:code,signal,
    }));
    process.exitCode = 1;
  });
}
module.exports = {buildReport,collectEvidence};
if (require.main === module) {
  if (process.argv[2] === "--internal-child" && process.send) {
    childMain().catch(() => { process.exitCode = 1; if (process.connected) process.disconnect(); });
  } else {
    operatorMain();
  }
}
