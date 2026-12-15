"use strict";

// Candidate DDL contract only; no application bootstrap, external DB or Prisma writes.
// Generate the baseline from the current schema and run SQL inside a fresh local container.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(execFile);
const api = path.resolve(__dirname, "..");
const db = "tad_billing_identity_fixture";
const name = "tad-billing-identity-" + randomUUID();

function docker(args, timeout = 30000) {
  return exec("docker", ["--host", "unix:///var/run/docker.sock", ...args],
    { timeout, maxBuffer: 4 * 1024 * 1024 });
}

async function sql(statement) {
  const result = await docker(["exec", name, "psql", "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-c", statement]);
  return result.stdout.trim();
}

async function ready() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      if (await sql("SELECT current_database() || ':' || current_setting('listen_addresses')") === db + ":*") return;
    } catch { /* Wait for the final server, not the init process. */ }
    await delay(250);
  }
  throw new Error("Fixture PostgreSQL readiness timeout");
}

function fixtureDDL(full) {
  const tables = ["advertisers", "advertiser_subscriptions", "invoices"];
  const statements = full.split(";").map(part =>
    part.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").trim()
  ).filter(Boolean);
  const selected = [];
  for (const table of tables) {
    const matches = statements.filter(s => s.startsWith('CREATE TABLE "' + table + '" ('));
    assert.equal(matches.length, 1, "Missing baseline table " + table);
    selected.push(matches[0]);
  }
  for (const statement of statements) {
    const index = statement.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
    if (index && tables.includes(index[1])) selected.push(statement);
    const fk = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT .* REFERENCES "([^"]+)"/);
    if (fk && tables.includes(fk[1]) && tables.includes(fk[2])) selected.push(statement);
  }
  return selected.join(";\n") + ";";
}

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const a = id(1), b = id(2), sub = id(3), sub2 = "legacy-text-subscription-fixture";
const period = "2026-12-01 04:00:00.123";
function invoice(n, owner = a, subscription = null, cycle = null, status = "PENDING", candidate = true) {
  const columns = candidate ? ", subscription_id, billing_period" : "";
  const values = candidate ? ", " + (subscription ? "'" + subscription + "'" : "NULL") + ", " +
    (cycle ? "'" + cycle + "'" : "NULL") : "";
  return "INSERT INTO public.invoices (id, advertiser_id, issue_date, due_date, subtotal, tax_amount, total_amount, status, updated_at" +
    columns + ") VALUES ('" + id(n) + "', '" + owner + "', now(), now(), 7500, 1350, 8850, '" +
    status + "', now()" + values + ")";
}

async function mustReject(statement, condition) {
  // Match the intended PostgreSQL SQLSTATE, not merely any error.
  await sql("DO $test$ BEGIN BEGIN " + statement +
    "; RAISE EXCEPTION 'expected rejection'; EXCEPTION WHEN " + condition +
    " THEN NULL; END; END $test$;");
}

async function verify() {
  try {
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", name,
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    await ready();
    const prismaCli = require.resolve("prisma/build/index.js");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff", "--from-empty",
      "--to-schema-datamodel", path.join(api, "prisma/schema.prisma"), "--script"], {
      cwd: api, env: { ...process.env, DATABASE_URL: "postgresql://fixture@127.0.0.1:1/fixture" },
      timeout: 60000, maxBuffer: 4 * 1024 * 1024
    });
    await sql(fixtureDDL(diff.stdout));
    // Fail explicitly if the actual generated baseline changes, rather than
    // coercing or silently migrating subscription identities to another type.
    assert.equal(await sql("SELECT format_type(atttypid, atttypmod) FROM pg_attribute " +
      "WHERE attrelid='public.advertiser_subscriptions'::regclass AND attname='id' AND NOT attisdropped"), "text");
    assert.equal(await sql("SELECT format_type(atttypid, atttypmod) FROM pg_attribute " +
      "WHERE attrelid='public.advertiser_subscriptions'::regclass AND attname='next_billing_date' AND NOT attisdropped"),
      "timestamp(3) without time zone");
    await sql("INSERT INTO public.advertisers (id, company_name, contact_name, email, updated_at) VALUES " +
      "('" + a + "','Fixture A','Contact A','a@example.invalid',now())," +
      "('" + b + "','Fixture B','Contact B','b@example.invalid',now());" +
      "INSERT INTO public.advertiser_subscriptions (id, advertiser_id, number_of_screens, next_billing_date, updated_at) VALUES " +
      "('" + sub + "','" + a + "',3,'" + period + "',now())," +
      "('" + sub2 + "','" + b + "',3,'" + period + "',now());" +
      invoice(10, a, null, null, "PAID", false) + ";" +
      invoice(11, a, null, null, "PROFORMA", false) + ";");
    const candidate = fs.readFileSync(path.join(api, "../../docs/architecture/fixtures/billing-identity-expand-727.sql"), "utf8");
    await sql(candidate);
    assert.equal(await sql("SELECT format_type(atttypid, atttypmod) FROM pg_attribute " +
      "WHERE attrelid='public.invoices'::regclass AND attname='subscription_id' AND NOT attisdropped"), "text");
    assert.equal(await sql("SELECT format_type(atttypid, atttypmod) FROM pg_attribute " +
      "WHERE attrelid='public.invoices'::regclass AND attname='billing_period' AND NOT attisdropped"),
      "timestamp(3) without time zone");
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE subscription_id IS NULL AND billing_period IS NULL AND total_amount=8850"), "2");
    await sql(invoice(12, a, null, null, "PROFORMA"));
    await sql(invoice(13, a, sub, period));
    await mustReject(invoice(14, a, sub, period), "unique_violation");
    await mustReject(invoice(15, a, sub, null), "check_violation");
    await mustReject(invoice(16, a, null, period), "check_violation");
    await mustReject(invoice(17, b, sub, "2027-01-01 04:00:00.123"), "foreign_key_violation");
    await mustReject(invoice(18, a, id(99), period), "foreign_key_violation");
    await mustReject("DELETE FROM public.advertiser_subscriptions WHERE id='" + sub + "'", "foreign_key_violation");
    await sql(invoice(19, b, sub2, period));
    await sql(invoice(20, a, sub, "2027-01-01 04:00:00.123"));
    await sql("BEGIN; " + invoice(21, a, sub, "2027-02-01 04:00:00.123") + "; ROLLBACK;");
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE id='" + id(21) + "'"), "0");
    await sql(invoice(22, a, sub, "2027-02-01 04:00:00.123"));
    const race = "2027-03-01 04:00:00.123";
    const conflict = " ON CONFLICT (subscription_id,billing_period) DO NOTHING";
    const results = await Promise.all([
      sql("BEGIN; " + invoice(23, a, sub, race) + conflict + "; SELECT pg_sleep(0.5); COMMIT;"),
      sql("BEGIN; " + invoice(24, a, sub, race) + conflict + "; COMMIT;"),
    ]);
    assert.equal(results.length, 2);
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE subscription_id='" + sub + "' AND billing_period='" + race + "'"), "1");
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE subscription_id IS NULL AND billing_period IS NULL"), "3");
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), "8");
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE total_amount <> 8850"), "0");
  } finally {
    try {
      await docker(["stop", "--time", "10", name]);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm", "-f", name]);
        throw error;
      }
    }
  }
  console.log("TAD_BILLING_IDENTITY_EXPAND_PASS");
}

if (process.platform !== "linux" || process.argv.length !== 3 || process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_BILLING_IDENTITY_EXPAND_FAIL:", error.message);
    process.exitCode = 1;
  });
}
