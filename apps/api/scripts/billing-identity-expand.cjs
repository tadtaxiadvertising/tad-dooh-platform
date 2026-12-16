"use strict";

// Candidate DDL contract only; no application bootstrap, external DB or Prisma writes.
// Generate the baseline from the current schema and run SQL inside a fresh local container.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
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
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-billing-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  let clients = [];
  try {
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", name,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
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
    // Independent fixture for the financial unit of work: lock + invoice +
    // next period + durable delivery intent. Never execute against live DB.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-atomic-transaction-727.sql"), "utf8"));
    const atomic = "atomic-subscription-fixture";
    const cancelled = "cancelled-subscription-fixture";
    const firstPeriod = "2027-01-31 04:00:00.123";
    const secondPeriod = "2027-02-28 04:00:00.123";
    await sql("INSERT INTO public.advertiser_subscriptions " +
      "(id, advertiser_id, number_of_screens, monthly_rate, tax_rate, status, next_billing_date, updated_at) VALUES " +
      "('" + atomic + "','" + a + "',3,2500,0.18,'ACTIVE','" + firstPeriod + "',now())," +
      "('" + cancelled + "','" + a + "',3,2500,0.18,'CANCELLED','" + firstPeriod + "',now())");
    function bill(n, cycle = firstPeriod, cutoff = firstPeriod, owner = a, subscription = atomic) {
      return "SELECT public.bill_subscription_fixture('" + subscription + "','" +
        owner + "','" + cycle + "','" + cutoff + "','" + id(n) + "')";
    }
    async function assertPeriod(expected) {
      assert.equal(await sql("SELECT next_billing_date::text FROM public.advertiser_subscriptions WHERE id='" +
        atomic + "'"), expected);
    }
    async function assertAtomicCounts(expected) {
      assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE subscription_id='" + atomic + "'"),
        String(expected));
      assert.equal(await sql("SELECT count(*) FROM public.billing_delivery_fixture"), String(expected));
    }
    await mustReject(bill(30, secondPeriod), "invalid_parameter_value");
    await mustReject(bill(30, firstPeriod, "2027-01-30 04:00:00.123"), "invalid_parameter_value");
    await mustReject(bill(30, firstPeriod, firstPeriod, b), "no_data_found");
    await mustReject(bill(30, firstPeriod, firstPeriod, a, cancelled), "invalid_parameter_value");
    await mustReject(bill(30, firstPeriod, firstPeriod, a, "missing-subscription"), "no_data_found");
    await assertAtomicCounts(0);
    await assertPeriod(firstPeriod);

    // Two independent sessions with identical requested period; both return
    // the same durable invoice, regardless of which session wins the row lock.
    const issued = await Promise.all([
      sql("BEGIN; " + bill(31) + "; SELECT pg_sleep(0.5); COMMIT;"),
      sql("BEGIN; " + bill(32) + "; COMMIT;"),
    ]);
    assert.equal(issued[0], issued[1]);
    assert.ok([id(31), id(32)].includes(issued[0]));
    await assertAtomicCounts(1);
    await assertPeriod(secondPeriod);
    assert.equal(await sql("SELECT total_amount::text FROM public.invoices WHERE id='" + issued[0] + "'"), "8850");
    assert.equal(await sql("SELECT status || ':' || number_of_screens || ':' || monthly_rate || ':' || tax_rate " +
      "FROM public.billing_delivery_fixture WHERE invoice_id='" + issued[0] + "'"), "PENDING:3:2500:0.18");
    // A later retry must not reprice or move the following period.
    await sql("UPDATE public.advertiser_subscriptions SET monthly_rate=3000 WHERE id='" + atomic + "'");
    assert.equal(await sql(bill(33, firstPeriod, secondPeriod)), issued[0]);
    await assertAtomicCounts(1);
    await assertPeriod(secondPeriod);
    assert.equal(await sql("SELECT total_amount::text FROM public.invoices WHERE id='" + issued[0] + "'"), "8850");
    await mustReject(bill(33, "2026-12-31 04:00:00.123", secondPeriod), "invalid_parameter_value");

    // Inject an actual constraint failure after invoice insert and period update.
    await sql("ALTER TABLE public.billing_delivery_fixture ADD CONSTRAINT synthetic_delivery_failure " +
      "CHECK (invoice_id <> '" + id(34) + "'::uuid)");
    await mustReject(bill(34, secondPeriod, secondPeriod), "check_violation");
    await assertAtomicCounts(1);
    await assertPeriod(secondPeriod);
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE id='" + id(34) + "'"), "0");
    await sql("ALTER TABLE public.billing_delivery_fixture DROP CONSTRAINT synthetic_delivery_failure");
    assert.equal(await sql(bill(34, secondPeriod, secondPeriod)), id(34));
    await assertAtomicCounts(2);
    await assertPeriod("2027-03-28 04:00:00.123");
    assert.equal(await sql("SELECT total_amount::text FROM public.invoices WHERE id='" + id(34) + "'"), "10620");
    // Old-period replay still returns original invoice after the next cycle.
    assert.equal(await sql(bill(35, firstPeriod, secondPeriod)), issued[0]);
    await assertAtomicCounts(2);
    await assertPeriod("2027-03-28 04:00:00.123");
    console.log("TAD_BILLING_ATOMIC_TRANSACTION_FIXTURE_PASS");
    // Real generated Prisma client; explicit private Unix socket, no ambient DB.
    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    const { PrismaClient } = require("@prisma/client");
    require("ts-node").register({
      project: path.join(api, "tsconfig.json"),
      transpileOnly: false,
      compilerOptions: { rootDir: api, strict: true },
    });
    const { billSubscriptionPrismaFixture } = require("./billing-atomic-prisma-fixture.ts");
    const first = new PrismaClient({ datasources: { db: { url: url.href } } });
    const second = new PrismaClient({ datasources: { db: { url: url.href } } });
    clients = [first, second];
    const prismaSub = "prisma-atomic-subscription-fixture";
    await sql("INSERT INTO public.advertiser_subscriptions " +
      "(id, advertiser_id, number_of_screens, monthly_rate, tax_rate, status, next_billing_date, updated_at) VALUES " +
      "('" + prismaSub + "','" + a + "',3,2500,0.18,'ACTIVE','" + firstPeriod + "',now())");
    const firstDate = new Date(firstPeriod.replace(" ", "T") + "Z");
    const secondDate = new Date(secondPeriod.replace(" ", "T") + "Z");
    const invoke = (client, n, cycle = firstDate, cutoff = cycle, owner = a) =>
      billSubscriptionPrismaFixture(client, {
        subscriptionId: prismaSub, advertiserId: owner, period: cycle,
        cutoff, invoiceId: id(n),
      });
    async function checkPrismaState(count, expectedDate) {
      assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE subscription_id='" + prismaSub + "'"), String(count));
      assert.equal(await sql("SELECT count(*) FROM public.billing_delivery_fixture d JOIN public.invoices i ON i.id=d.invoice_id WHERE i.subscription_id='" + prismaSub + "'"), String(count));
      const subscription = await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } });
      assert.equal(subscription.nextBillingDate.toISOString(), expectedDate.toISOString());
    }
    await assert.rejects(invoke(first, 40, firstDate, firstDate, b), /SUBSCRIPTION_UNAVAILABLE/);
    await assert.rejects(invoke(first, 40, secondDate, secondDate), /PERIOD_NOT_ELIGIBLE/);
    await checkPrismaState(0, firstDate);
    const concurrent = await Promise.all([invoke(first, 41), invoke(second, 42)]);
    assert.equal(concurrent[0].invoiceId, concurrent[1].invoiceId);
    assert.equal(concurrent.filter(result => result.replayed).length, 1);
    await checkPrismaState(1, secondDate);
    const originalId = concurrent[0].invoiceId;
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: originalId } })).totalAmount, 8850);
    await first.advertiserSubscription.update({ where: { id: prismaSub }, data: { monthlyRate: 3000 } });
    assert.deepEqual(await invoke(second, 43, firstDate, secondDate), { invoiceId: originalId, replayed: true });
    await checkPrismaState(1, secondDate);
    await sql("ALTER TABLE public.billing_delivery_fixture ADD CONSTRAINT synthetic_prisma_delivery_failure CHECK (invoice_id <> '" + id(44) + "'::uuid)");
    await assert.rejects(invoke(first, 44, secondDate), error =>
      error?.code === "P2010" && error?.meta?.code === "23514");
    await checkPrismaState(1, secondDate);
    assert.equal(await first.invoice.findUnique({ where: { id: id(44) } }), null);
    await sql("ALTER TABLE public.billing_delivery_fixture DROP CONSTRAINT synthetic_prisma_delivery_failure");
    assert.deepEqual(await invoke(second, 44, secondDate), { invoiceId: id(44), replayed: false });
    await checkPrismaState(2, new Date("2027-03-28T04:00:00.123Z"));
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: id(44) } })).totalAmount, 10620);
    assert.deepEqual(await invoke(first, 45, firstDate, secondDate), { invoiceId: originalId, replayed: true });
    console.log("TAD_BILLING_ATOMIC_PRISMA_FIXTURE_PASS");

    // Persisted delivery state: simulate workers with independent SQL sessions.
    // No provider call is made. All timestamps and tokens below are synthetic.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-delivery-recovery-727.sql"), "utf8"));
    const t0 = "2027-03-01 00:00:00";
    const t1 = "2027-03-01 00:01:00";
    const t5 = "2027-03-01 00:05:00";
    const t6 = "2027-03-01 00:06:00";
    const t10 = "2027-03-01 00:10:00";
    const aToken = id(51), bToken = id(52), cToken = id(53);
    const claim = (invoice, token, time) =>
      "SELECT public.claim_billing_delivery_fixture('" + invoice + "','" + token + "','" + time + "')";
    const startSend = (invoice, token, time) =>
      "SELECT public.start_billing_send_fixture('" + invoice + "','" + token + "','" + time + "')";
    const finish = (invoice, token, time, outcome) =>
      "SELECT public.finish_billing_send_fixture('" + invoice + "','" + token + "','" + time + "','" + outcome + "')";
    const recover = (invoice, time) =>
      "SELECT public.recover_billing_delivery_fixture('" + invoice + "','" + time + "')";
    const state = invoice => sql("SELECT status || ':' || attempt_count FROM public.billing_delivery_fixture WHERE invoice_id='" + invoice + "'");
    const terms = invoice => sql("SELECT number_of_screens || ':' || monthly_rate || ':' || tax_rate FROM public.billing_delivery_fixture WHERE invoice_id='" + invoice + "'");
    const beforeCount = await sql("SELECT count(*) FROM public.invoices");
    const beforePeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();
    assert.equal(await terms(originalId), "3:2500:0.18");
    await mustReject("UPDATE public.billing_delivery_fixture SET monthly_rate=9000 WHERE invoice_id='" + originalId + "'", "check_violation");
    assert.equal(await terms(originalId), "3:2500:0.18");
    // Race for one invoice; exactly one acquisition succeeds.
    const claims = await Promise.all([
      sql("BEGIN; " + claim(originalId, aToken, t0) + "; SELECT pg_sleep(0.5); COMMIT;"),
      sql(claim(originalId, bToken, t0)),
    ]);
    assert.deepEqual(claims.slice().sort(), ["f", "t"]);
    const winner = claims[0] === "t" ? aToken : bToken;
    const loser = winner === aToken ? bToken : aToken;
    assert.equal(await state(originalId), "CLAIMED:1");
    assert.equal(await sql(startSend(originalId, loser, t1)), "f");
    assert.equal(await sql(recover(originalId, t1)), "f");
    // Worker dies before sending; lease expires and new session can acquire.
    assert.equal(await sql(recover(originalId, t5)), "t");
    assert.equal(await state(originalId), "PENDING:1");
    assert.equal(await sql(claim(originalId, cToken, t5)), "t");
    assert.equal(await sql(startSend(originalId, winner, t6)), "f");
    assert.equal(await sql(startSend(originalId, cToken, t6)), "t");
    assert.equal(await sql(finish(originalId, winner, t6, "SENT")), "f");
    assert.equal(await sql(finish(originalId, cToken, t6, "SENT")), "t");
    assert.equal(await state(originalId), "SENT:2");
    assert.equal(await sql(claim(originalId, aToken, t10)), "f");
    // A crash after entering SENDING is not safe to retry automatically.
    assert.equal(await sql(claim(id(44), aToken, t0)), "t");
    assert.equal(await sql(startSend(id(44), aToken, t1)), "t");
    assert.equal(await sql(recover(id(44), t5)), "t");
    assert.equal(await state(id(44)), "UNCERTAIN:1");
    assert.equal(await sql(claim(id(44), bToken, t6)), "f");
    assert.equal(await sql(finish(id(44), aToken, t6, "SENT")), "f");
    // Known non-delivery can retry, capped at three total acquisitions.
    for (const token of [aToken, bToken, cToken]) {
      assert.equal(await sql(claim(issued[0], token, t0)), "t");
      assert.equal(await sql(startSend(issued[0], token, t1)), "t");
      assert.equal(await sql(finish(issued[0], token, t1, "NOT_SENT")), "t");
    }
    assert.equal(await state(issued[0]), "FAILED:3");
    assert.equal(await sql(claim(issued[0], id(54), t6)), "f");
    // Explicit ambiguous provider result also requires reconciliation.
    assert.equal(await sql(claim(id(34), aToken, t0)), "t");
    assert.equal(await sql(startSend(id(34), aToken, t1)), "t");
    assert.equal(await sql(finish(id(34), aToken, t1, "UNKNOWN")), "t");
    assert.equal(await state(id(34)), "UNCERTAIN:1");
    assert.equal(await sql(claim(id(34), bToken, t6)), "f");
    // Re-read after independent sessions; delivery never creates or reprices invoices.
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), beforeCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: originalId } })).totalAmount, 8850);
    assert.equal(await terms(originalId), "3:2500:0.18");
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), beforePeriod);
    console.log("TAD_BILLING_DELIVERY_RECOVERY_FIXTURE_PASS");

    // Exercise worker orchestration against real Prisma and durable state.
    const { deliverBillingFixture } = require("./billing-delivery-worker-fixture.ts");
    const workerPeriods = ["2027-03-28", "2027-04-28", "2027-05-28", "2027-06-28"];
    for (const [index, day] of workerPeriods.entries()) {
      const cycle = new Date(day + "T04:00:00.123Z");
      assert.deepEqual(await invoke(first, 61 + index, cycle), {
        invoiceId: id(61 + index), replayed: false,
      });
    }
    const workerCount = await sql("SELECT count(*) FROM public.invoices");
    const workerPeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();
    let clock = new Date("2027-08-01T00:00:00Z");
    const at = () => clock.toISOString().slice(0, -1);
    const request = n => ({ invoiceId: id(n), advertiserId: a });
    let prepared = 0;
    let sends = 0;
    const ports = {
      now: () => new Date(clock),
      prepare: async snapshot => {
        prepared++;
        assert.ok(Object.isFrozen(snapshot));
        assert.equal(snapshot.advertiserId, a);
        assert.equal(snapshot.numberOfScreens, 3);
        assert.equal(snapshot.monthlyRate, 3000);
        assert.equal(snapshot.taxRate, 0.18);
        assert.equal(snapshot.totalAmount, 10620);
        return Buffer.from(snapshot.invoiceId);
      },
      sendOnce: async document => {
        sends++;
        assert.match(await state(document.toString()), /^SENDING:/);
        return "SENT";
      },
    };
    // Ownership must be checked before preparing or invoking the transport.
    await assert.rejects(deliverBillingFixture(first, { ...request(61), advertiserId: b }, ports), /INVOICE_UNAVAILABLE/);
    assert.equal(prepared, 0);
    assert.equal(sends, 0);
    const deliveries = await Promise.all([
      deliverBillingFixture(first, request(61), ports),
      deliverBillingFixture(second, request(61), ports),
    ]);
    assert.deepEqual(deliveries.slice().sort(), ["NOT_CLAIMED", "SENT"]);
    assert.equal(prepared, 1);
    assert.equal(sends, 1);
    assert.equal(await state(id(61)), "SENT:1");
    assert.equal(await deliverBillingFixture(second, request(61), ports), "NOT_CLAIMED");

    // Failed preparation leaves a durable claim; a replacement session can
    // recover it after expiry. The transport is never called by failed prep.
    const failedPreparation = {
      ...ports,
      prepare: async () => { throw new Error("synthetic PDF error"); },
    };
    assert.equal(await deliverBillingFixture(first, request(62), failedPreparation), "PREPARE_FAILED");
    assert.equal(sends, 1);
    assert.equal(await state(id(62)), "CLAIMED:1");
    clock = new Date("2027-08-01T00:05:00Z");
    assert.equal(await sql(recover(id(62), at())), "t");
    assert.equal(await deliverBillingFixture(second, request(62), ports), "SENT");
    assert.equal(await state(id(62)), "SENT:2");
    assert.equal(sends, 2);

    // A transport exception is ambiguous even if it looks retryable.
    const ambiguous = {
      ...ports,
      sendOnce: async () => { sends++; throw new Error("synthetic disconnect"); },
    };
    assert.equal(await deliverBillingFixture(first, request(63), ambiguous), "UNKNOWN");
    assert.equal(await state(id(63)), "UNCERTAIN:1");
    assert.equal(await deliverBillingFixture(second, request(63), ports), "NOT_CLAIMED");
    assert.equal(sends, 3);

    // Lease expiry while preparing prevents a stale worker from sending.
    const stale = {
      ...ports,
      prepare: async snapshot => {
        const document = await ports.prepare(snapshot);
        clock = new Date("2027-08-01T00:10:00Z");
        assert.equal(await sql(recover(id(64), at())), "t");
        return document;
      },
    };
    assert.equal(await deliverBillingFixture(first, request(64), stale), "FENCED");
    assert.equal(await state(id(64)), "PENDING:1");
    assert.equal(sends, 3);
    // If a transport has already begun, expiry must quarantine even a late
    // positive result. No new automatic send may follow a lost acknowledgement.
    const late = {
      ...ports,
      sendOnce: async document => {
        sends++;
        assert.match(await state(document.toString()), /^SENDING:/);
        clock = new Date("2027-08-01T00:15:00Z");
        assert.equal(await sql(recover(id(64), at())), "t");
        return "SENT";
      },
    };
    assert.equal(await deliverBillingFixture(second, request(64), late), "FENCED");
    assert.equal(await state(id(64)), "UNCERTAIN:2");
    assert.equal(await deliverBillingFixture(first, request(64), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), workerCount);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), workerPeriod);
    console.log("TAD_BILLING_DELIVERY_WORKER_FIXTURE_PASS");

    // Independently verified evidence is simulated here; never infer delivery
    // from a timeout, missing provider record, or the expired worker token.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-delivery-reconciliation-727.sql"), "utf8"));
    const operator = id(71);
    const confirm = (invoice, attempt, evidence, owner = a, actor = operator) =>
      "SELECT public.confirm_billing_delivery_fixture('" + invoice + "','" + owner + "'," +
      attempt + ",'" + actor + "','" + evidence + "','2027-08-02 00:00:00')";
    const auditCount = invoice => sql("SELECT count(*) FROM public.billing_reconciliation_fixture WHERE invoice_id='" + invoice + "'");
    const reconciledCount = await sql("SELECT count(*) FROM public.invoices");
    await mustReject(confirm(id(63), 1, "fixture-confirmation-63", b), "no_data_found");
    await mustReject(confirm(id(63), 2, "fixture-confirmation-63"), "object_not_in_prerequisite_state");
    await mustReject(confirm(id(63), 1, " "), "invalid_parameter_value");
    await mustReject(confirm(id(61), 1, "fixture-already-sent"), "object_not_in_prerequisite_state");
    assert.equal(await state(id(63)), "UNCERTAIN:1");
    assert.equal(await auditCount(id(63)), "0");
    // Same evidence and actor can be replayed; only one audit row is committed.
    const confirmations = await Promise.all([
      sql("BEGIN; " + confirm(id(63), 1, "fixture-confirmation-63") + "; SELECT pg_sleep(0.5); COMMIT;"),
      sql(confirm(id(63), 1, "fixture-confirmation-63")),
    ]);
    assert.deepEqual(confirmations.slice().sort(), ["CONFIRMED", "REPLAYED"]);
    assert.equal(await state(id(63)), "SENT:1");
    assert.equal(await auditCount(id(63)), "1");
    assert.equal(await sql("SELECT attempt_count || ':' || operator_id || ':' || evidence_ref FROM public.billing_reconciliation_fixture WHERE invoice_id='" + id(63) + "'"), "1:" + operator + ":fixture-confirmation-63");
    await mustReject(confirm(id(63), 1, "fixture-conflict"), "object_not_in_prerequisite_state");
    await mustReject(confirm(id(63), 1, "fixture-confirmation-63", a, id(72)), "object_not_in_prerequisite_state");
    await mustReject(confirm(id(64), 2, "fixture-confirmation-63"), "unique_violation");
    assert.equal(await state(id(64)), "UNCERTAIN:2");
    assert.equal(await auditCount(id(64)), "0");
    // Audit insert and status change must commit or roll back together.
    await sql("ALTER TABLE public.billing_delivery_fixture ADD CONSTRAINT synthetic_reconciliation_failure CHECK (invoice_id <> '" + id(64) + "'::uuid OR status <> 'SENT')");
    await mustReject(confirm(id(64), 2, "fixture-confirmation-64"), "check_violation");
    assert.equal(await state(id(64)), "UNCERTAIN:2");
    assert.equal(await auditCount(id(64)), "0");
    await sql("ALTER TABLE public.billing_delivery_fixture DROP CONSTRAINT synthetic_reconciliation_failure");
    assert.equal(await sql(confirm(id(64), 2, "fixture-confirmation-64")), "CONFIRMED");
    assert.equal(await state(id(64)), "SENT:2");
    assert.equal(await auditCount(id(64)), "1");
    await mustReject("UPDATE public.billing_reconciliation_fixture SET evidence_ref='fixture-modified' WHERE invoice_id='" + id(63) + "'", "object_not_in_prerequisite_state");
    await mustReject("DELETE FROM public.billing_reconciliation_fixture WHERE invoice_id='" + id(63) + "'", "object_not_in_prerequisite_state");
    assert.equal(await deliverBillingFixture(first, request(63), ports), "NOT_CLAIMED");
    assert.equal(await deliverBillingFixture(second, request(64), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), reconciledCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: id(63) } })).totalAmount, 10620);
    assert.equal(await terms(id(63)), "3:3000:0.18");
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), workerPeriod);
    console.log("TAD_BILLING_RECONCILIATION_FIXTURE_PASS");

    // New send attempts persist correlation before external transport begins.
    // Existing uncertain rows without an attempt identity cannot be retrofitted.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-evidence-727.sql"), "utf8"));
    const correlationInvoice = id(65);
    const correlationCycle = new Date("2027-07-28T04:00:00.123Z");
    assert.deepEqual(await invoke(first, 65, correlationCycle), {
      invoiceId: correlationInvoice, replayed: false,
    });
    const correlationToken = id(81);
    const evidenceToken = "fixture-verified-evidence-65";
    const scope = "INSERT INTO public.billing_operator_scope_fixture VALUES ('" + operator + "','" + a + "')";
    await sql(scope);
    const verifiedConfirm = (invoice, attempt, evidence, owner = a, actor = operator) =>
      "SELECT public.reconcile_verified_billing_fixture('" + invoice + "','" + owner + "'," +
      attempt + ",'" + actor + "','" + evidence + "','2027-09-02 00:00:00')";
    const registerEvidence = (invoice, attempt, token, reference, accepted = true) =>
      "INSERT INTO public.billing_verified_evidence_fixture VALUES ('" + reference + "','" +
      invoice + "'," + attempt + ",'" + token + "'," + accepted + ")";
    const attempts = invoice => sql("SELECT count(*) FROM public.billing_send_attempt_fixture WHERE invoice_id='" + invoice + "'");
    assert.equal(await attempts(id(63)), "0");
    assert.equal(await sql(claim(correlationInvoice, id(80), t0)), "t");
    assert.equal(await attempts(correlationInvoice), "0");
    assert.equal(await sql(recover(correlationInvoice, t5)), "t");
    assert.equal(await sql(claim(correlationInvoice, correlationToken, t5)), "t");
    assert.equal(await sql(startSend(correlationInvoice, correlationToken, t6)), "t");
    assert.equal(await attempts(correlationInvoice), "1");
    assert.equal(await sql("SELECT correlation_id::text FROM public.billing_send_attempt_fixture WHERE invoice_id='" + correlationInvoice + "' AND attempt_count=2"), correlationToken);
    assert.equal(await sql(recover(correlationInvoice, t10)), "t");
    assert.equal(await state(correlationInvoice), "UNCERTAIN:2");
    await mustReject(verifiedConfirm(correlationInvoice, 2, evidenceToken), "object_not_in_prerequisite_state");
    await mustReject(registerEvidence(correlationInvoice, 1, correlationToken, "fixture-wrong-attempt"), "foreign_key_violation");
    await mustReject(registerEvidence(correlationInvoice, 2, id(82), "fixture-wrong-token"), "foreign_key_violation");
    await mustReject(registerEvidence(id(63), 1, correlationToken, "fixture-legacy-attempt"), "foreign_key_violation");
    await mustReject(registerEvidence(correlationInvoice, 2, correlationToken, "fixture-negative", false), "check_violation");
    await sql(registerEvidence(correlationInvoice, 2, correlationToken, evidenceToken));
    await mustReject(verifiedConfirm(correlationInvoice, 2, evidenceToken, a, id(72)), "insufficient_privilege");
    await mustReject(verifiedConfirm(correlationInvoice, 2, evidenceToken, b), "insufficient_privilege");
    await mustReject(verifiedConfirm(correlationInvoice, 1, evidenceToken), "object_not_in_prerequisite_state");
    await mustReject(verifiedConfirm(id(64), 2, evidenceToken), "object_not_in_prerequisite_state");
    await mustReject("UPDATE public.billing_verified_evidence_fixture SET evidence_ref='fixture-tampered' WHERE evidence_ref='" + evidenceToken + "'", "object_not_in_prerequisite_state");
    await mustReject("DELETE FROM public.billing_send_attempt_fixture WHERE invoice_id='" + correlationInvoice + "'", "object_not_in_prerequisite_state");
    const finalCount = await sql("SELECT count(*) FROM public.invoices");
    const finalPeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();
    assert.equal(await sql(verifiedConfirm(correlationInvoice, 2, evidenceToken)), "CONFIRMED");
    assert.equal(await sql(verifiedConfirm(correlationInvoice, 2, evidenceToken)), "REPLAYED");
    assert.equal(await state(correlationInvoice), "SENT:2");
    assert.equal(await auditCount(correlationInvoice), "1");
    await sql("DELETE FROM public.billing_operator_scope_fixture WHERE operator_id='" + operator + "' AND advertiser_id='" + a + "'");
    await mustReject(verifiedConfirm(correlationInvoice, 2, evidenceToken), "insufficient_privilege");
    assert.equal(await deliverBillingFixture(first, request(65), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), finalCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: correlationInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), finalPeriod);
    console.log("TAD_BILLING_VERIFIED_EVIDENCE_FIXTURE_PASS");

    // Use actual separate PostgreSQL sessions, not SET ROLE under postgres:
    // session_user must identify the authenticated fixture login.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-role-boundary-727.sql"), "utf8"));
    async function sqlAs(role, statement) {
      const result = await docker(["exec", name, "psql", "-X", "-qAt",
        "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
        "-U", role, "-d", db, "-c", statement]);
      return result.stdout.trim();
    }
    const opA = "tad_operator_a_fixture";
    const opB = "tad_operator_b_fixture";
    const ingest = "tad_evidence_ingest_fixture";
    const roleDenied = (role, statement) =>
      assert.rejects(sqlAs(role, statement), error => /42501/.test(error.stderr || ""));
    await sql("INSERT INTO public.billing_operator_login_fixture (login_role, operator_id) VALUES ('" + opA + "','" + operator + "'),('" + opB + "','" + id(72) + "');" +
      scope + "; INSERT INTO public.billing_operator_scope_fixture VALUES ('" + id(72) + "','" + b + "')");
    assert.equal(await sqlAs(opA, "SELECT session_user"), opA);
    assert.equal(await sqlAs(opB, "SELECT session_user"), opB);
    const roleInvoice = id(66);
    const roleCycle = new Date("2027-08-28T04:00:00.123Z");
    assert.deepEqual(await invoke(first, 66, roleCycle), {
      invoiceId: roleInvoice, replayed: false,
    });
    const roleToken = id(83);
    const roleEvidence = "fixture-role-evidence-66";
    assert.equal(await sql(claim(roleInvoice, roleToken, t0)), "t");
    assert.equal(await sql(startSend(roleInvoice, roleToken, t1)), "t");
    assert.equal(await sql(recover(roleInvoice, t5)), "t");
    assert.equal(await state(roleInvoice), "UNCERTAIN:1");
    const reconcileRole = (owner = a) =>
      "SELECT public.reconcile_as_operator_fixture('" + roleInvoice + "','" +
      owner + "',1,'" + roleEvidence + "')";
    const evidenceInsert = registerEvidence(roleInvoice, 1, roleToken, roleEvidence);
    await roleDenied(opA, evidenceInsert);
    await roleDenied(opA, scope);
    await roleDenied(opA, "UPDATE public.billing_operator_login_fixture SET operator_id='" + id(72) + "'");
    await roleDenied(opA, "SELECT * FROM public.billing_verified_evidence_fixture");
    await roleDenied(opA, "UPDATE public.billing_delivery_fixture SET status='SENT' WHERE invoice_id='" + roleInvoice + "'");
    await roleDenied(opA, confirm(roleInvoice, 1, roleEvidence));
    await roleDenied(opA, verifiedConfirm(roleInvoice, 1, roleEvidence));
    await roleDenied(opA, "SET ROLE tad_reconcile_owner_fixture");
    await roleDenied(opA, "SET SESSION AUTHORIZATION " + opB);
    await roleDenied(ingest, reconcileRole());
    await roleDenied(ingest, "UPDATE public.billing_delivery_fixture SET status='SENT'");
    await roleDenied(ingest, "INSERT INTO public.billing_operator_login_fixture (login_role, operator_id) VALUES ('" + ingest + "','" + id(73) + "')");
    await assert.rejects(sqlAs(opA, reconcileRole()), error => /55000/.test(error.stderr || ""));
    assert.equal(await auditCount(roleInvoice), "0");
    assert.equal(await state(roleInvoice), "UNCERTAIN:1");
    await sqlAs(ingest, evidenceInsert);
    await roleDenied(ingest, "DELETE FROM public.billing_verified_evidence_fixture WHERE evidence_ref='" + roleEvidence + "'");
    await roleDenied(opB, reconcileRole());
    // A caller scoped to B must not learn whether A's evidence exists.
    // Compare SQLSTATE and generic message for foreign and missing invoices.
    const reconcileProbe = (invoice, evidence) =>
      "SELECT public.reconcile_as_operator_fixture('" + invoice + "','" +
      b + "',1,'" + evidence + "')";
    const unavailable = (statement) =>
      assert.rejects(sqlAs(opB, statement), error =>
        /P0002: Invoice unavailable/.test(error.stderr || ""));
    const missingEvidence = "fixture-missing-evidence-66";
    const missingInvoice = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    assert.equal(await sql("SELECT count(*) FROM public.invoices WHERE id='" + missingInvoice + "'"), "0");
    await unavailable(reconcileProbe(roleInvoice, roleEvidence));
    await unavailable(reconcileProbe(roleInvoice, missingEvidence));
    await unavailable(reconcileProbe(missingInvoice, roleEvidence));
    await unavailable(reconcileProbe(missingInvoice, missingEvidence));
    assert.equal(await state(roleInvoice), "UNCERTAIN:1");
    assert.equal(await auditCount(roleInvoice), "0");
    console.log("TAD_BILLING_TENANT_EVIDENCE_NONDISCLOSURE_FIXTURE_PASS");
    const roleCount = await sql("SELECT count(*) FROM public.invoices");
    const rolePeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();
    // The scope row is the revocation fence. Use separate authenticated
    // sessions and observe the actual wait graph, not a fixed sleep or
    // an assumed ordering of Promise.all. postgres is the fixture-only
    // grant administrator, not a proposed production capability.
    const revokeScope = "DELETE FROM public.billing_operator_scope_fixture WHERE operator_id='" +
      operator + "' AND advertiser_id='" + a + "'";
    const waitUntil = async (statement, message) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (await sql(statement) === "t") return;
        await delay(50);
      }
      throw new Error(message);
    };
    const settled = promise => promise.then(
      value => ({ ok: true, value }),
      error => ({ ok: false, error }));
    async function holdThenRace(holderRole, heldStatement, waiterRole, waitingStatement) {
      const holderLabel = "tad_727_scope_holder";
      const waiterLabel = "tad_727_scope_waiter";
      const holder = docker(["exec", "-i", name, "psql", "-X", "-qAt",
        "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
        "-U", holderRole, "-d", db]);
      const holderDone = settled(holder);
      let waiterDone;
      try {
        const input = holder.child.stdin;
        assert.ok(input);
        input.write("SET application_name = '" + holderLabel +
          "'; SET statement_timeout = '20s'; BEGIN ISOLATION LEVEL READ COMMITTED; " +
          heldStatement + ";\n");
        await waitUntil("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name='" +
          holderLabel + "' AND state='idle in transaction')", "Scope holder did not acquire its transaction");
        waiterDone = settled(sqlAs(waiterRole, "SET application_name = '" + waiterLabel +
          "'; SET statement_timeout = '20s'; " + waitingStatement));
        await waitUntil("SELECT EXISTS (SELECT 1 FROM pg_stat_activity w JOIN pg_stat_activity h " +
          "ON h.pid = ANY(pg_blocking_pids(w.pid)) WHERE w.application_name='" + waiterLabel +
          "' AND h.application_name='" + holderLabel + "')", "Scope contender did not block on holder");
        input.end("COMMIT;\n");
        const held = await holderDone;
        const waited = await waiterDone;
        if (!held.ok) throw held.error;
        return { holderOutput: held.value.stdout.trim(), waiter: waited };
      } finally {
        const input = holder.child.stdin;
        if (input && !input.writableEnded && !input.destroyed) input.end("ROLLBACK;\n");
        await holderDone;
        if (waiterDone) await waiterDone;
      }
    }

    // Revocation wins: confirmation must wait, recheck scope and fail.
    const revokedFirst = await holdThenRace("postgres", revokeScope, opA, reconcileRole());
    assert.equal(revokedFirst.waiter.ok, false);
    assert.match(revokedFirst.waiter.error.stderr || "", /42501: Reconciliation not authorized/);
    assert.equal(await state(roleInvoice), "UNCERTAIN:1");
    assert.equal(await auditCount(roleInvoice), "0");
    await roleDenied(opA, reconcileRole());
    await sql(scope); // Explicit fixture-only regrant for the reverse ordering.

    // Confirmation wins: revocation must wait until the authorized write
    // commits. The exact replay within that transaction remains idempotent.
    const confirmedFirst = await holdThenRace(opA, reconcileRole() + "; " +
      reconcileRole(), "postgres", revokeScope);
    assert.equal(confirmedFirst.holderOutput, "CONFIRMED\nREPLAYED");
    assert.equal(confirmedFirst.waiter.ok, true);
    assert.equal(await sql("SELECT count(*) FROM public.billing_operator_scope_fixture WHERE operator_id='" +
      operator + "' AND advertiser_id='" + a + "'"), "0");
    assert.equal(await state(roleInvoice), "SENT:1");
    assert.equal(await auditCount(roleInvoice), "1");
    assert.equal(await sql("SELECT operator_id::text FROM public.billing_reconciliation_fixture WHERE invoice_id='" + roleInvoice + "'"), operator);
    await roleDenied(opA, "DELETE FROM public.billing_reconciliation_fixture WHERE invoice_id='" + roleInvoice + "'");
    await roleDenied(opA, reconcileRole());
    console.log("TAD_BILLING_SCOPE_REVOCATION_RACE_FIXTURE_PASS");
    assert.equal(await deliverBillingFixture(first, request(66), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), roleCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: roleInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), rolePeriod);
    console.log("TAD_BILLING_ROLE_BOUNDARY_FIXTURE_PASS");

    // Shared backend login is a distinct trust boundary from individual
    // operator logins. Every call uses an explicit actor, never pool state.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-shared-backend-727.sql"), "utf8"));
    const backend = "tad_reconcile_backend_fixture";
    const backendInvoice = id(67);
    const backendCycle = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate;
    assert.deepEqual(await invoke(first, 67, backendCycle), {
      invoiceId: backendInvoice, replayed: false,
    });
    const backendToken = id(84);
    const backendEvidence = "fixture-backend-evidence-67";
    assert.equal(await sql(claim(backendInvoice, backendToken, t0)), "t");
    assert.equal(await sql(startSend(backendInvoice, backendToken, t1)), "t");
    assert.equal(await sql(recover(backendInvoice, t5)), "t");
    await sqlAs(ingest, registerEvidence(backendInvoice, 1, backendToken, backendEvidence));
    const viaBackend = (actor, owner = a) =>
      "SELECT billing_private_fixture.reconcile_from_backend('" + actor + "','" +
      backendInvoice + "','" + owner + "',1,'" + backendEvidence + "')";
    for (const role of [opA, opB, ingest]) {
      await roleDenied(role, viaBackend(operator));
    }
    await roleDenied(backend, "SET ROLE tad_reconcile_owner_fixture");
    await roleDenied(backend, "SET SESSION AUTHORIZATION " + opA);
    await roleDenied(backend, "SELECT * FROM public.invoices");
    await roleDenied(backend, "SELECT * FROM public.billing_operator_scope_fixture");
    await roleDenied(backend, "SELECT * FROM public.billing_verified_evidence_fixture");
    await roleDenied(backend, "SELECT * FROM public.billing_reconciliation_fixture");
    await roleDenied(backend, scope);
    await roleDenied(backend, revokeScope);
    await roleDenied(backend, "UPDATE public.billing_delivery_fixture SET status='SENT'");
    await roleDenied(backend, registerEvidence(backendInvoice, 1, backendToken, "fixture-backend-forged"));
    await roleDenied(backend, verifiedConfirm(backendInvoice, 1, backendEvidence));
    await roleDenied(backend, confirm(backendInvoice, 1, backendEvidence));
    await roleDenied(backend, reconcileRole());
    await roleDenied(backend, viaBackend(operator)); // Previously revoked.
    await roleDenied(backend, viaBackend(id(72))); // B cannot assert scope A.
    await assert.rejects(sqlAs(backend, viaBackend(id(72), b)), error =>
      /P0002: Invoice unavailable/.test(error.stderr || ""));
    assert.equal(await state(backendInvoice), "UNCERTAIN:1");
    assert.equal(await auditCount(backendInvoice), "0");
    await sql(scope); // Trusted fixture-only grant, never granted by backend.
    const backendCount = await sql("SELECT count(*) FROM public.invoices");
    const backendPeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();

    // A, B, A on the same connection, including a rejected B request.
    // The inner exception block rolls back only B's attempted operation.
    const sameConnection = "BEGIN; SELECT session_user; " + viaBackend(operator) +
      "; DO $test$ BEGIN BEGIN " + viaBackend(id(72)).replace(/^SELECT /, "PERFORM ") +
      "; RAISE EXCEPTION 'expected rejection'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $test$; " +
      viaBackend(operator) + "; SELECT session_user; COMMIT;";
    assert.equal(await sqlAs(backend, sameConnection),
      backend + "\nCONFIRMED\nREPLAYED\n" + backend);
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await sql("SELECT operator_id::text FROM public.billing_reconciliation_fixture WHERE invoice_id='" + backendInvoice + "'"), operator);
    await sql(revokeScope);
    await roleDenied(backend, viaBackend(operator));
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_SHARED_BACKEND_BOUNDARY_FIXTURE_PASS");

    // Scope administration is separate from reconciliation and ingestion.
    // All identities are synthetic; only bootstrap provisions the manager.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-scope-management-727.sql"), "utf8"));
    const managerRole = "tad_scope_manager_fixture";
    // Manager is also a known operator B under a separate login: self-grant
    // must fail even when the target exists in the operator registry.
    const managerId = id(72);
    await sql("INSERT INTO billing_private_fixture.scope_manager_fixture VALUES ('" +
      managerRole + "','" + managerId + "'); INSERT INTO billing_private_fixture.scope_manager_advertiser_fixture (manager_id, advertiser_id) VALUES ('" +
      managerId + "','" + a + "')");
    const changeScope = (target = operator, owner = a, grant = true) =>
      "SELECT billing_private_fixture.change_operator_scope('" + target + "','" +
      owner + "'," + grant + ")";
    const scopeAudit = "billing_private_fixture.scope_change_audit_fixture";
    const scopeCount = () => sql("SELECT count(*) FROM public.billing_operator_scope_fixture WHERE operator_id='" +
      operator + "' AND advertiser_id='" + a + "'");
    const scopeAuditCount = () => sql("SELECT count(*) FROM " + scopeAudit);
    for (const role of [opA, opB, ingest, backend]) {
      await roleDenied(role, changeScope());
    }
    await roleDenied(managerRole, "SET ROLE tad_scope_management_owner_fixture");
    await roleDenied(managerRole, scope);
    await roleDenied(managerRole, revokeScope);
    await roleDenied(managerRole, viaBackend(operator));
    await roleDenied(managerRole, reconcileRole());
    await roleDenied(managerRole, "SELECT * FROM public.invoices");
    await roleDenied(managerRole, "SELECT * FROM " + scopeAudit);
    await roleDenied(managerRole, "UPDATE billing_private_fixture.scope_manager_fixture SET manager_id='" + operator + "'");
    await roleDenied(managerRole, "INSERT INTO billing_private_fixture.scope_manager_advertiser_fixture (manager_id, advertiser_id) VALUES ('" + managerId + "','" + b + "')");
    await roleDenied(managerRole, changeScope(managerId)); // Self-grant.
    await roleDenied(managerRole, changeScope(operator, b)); // Outside manager scope.
    await roleDenied(managerRole, changeScope(id(99))); // Unknown operator.
    await roleDenied(managerRole, changeScope(operator, a, "NULL"));
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "0");

    // Grant and audit must commit together; an audit failure must roll back.
    await sqlAs(managerRole, "BEGIN; " + changeScope() + "; ROLLBACK;");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "0");
    await sql("ALTER TABLE " + scopeAudit +
      " ADD CONSTRAINT synthetic_scope_audit_failure CHECK (NOT granted)");
    await assert.rejects(sqlAs(managerRole, changeScope()), error =>
      /23514/.test(error.stderr || ""));
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "0");
    await sql("ALTER TABLE " + scopeAudit + " DROP CONSTRAINT synthetic_scope_audit_failure");

    // Explicitly authorized grant permits the existing exact replay only.
    assert.equal(await sqlAs(managerRole, changeScope()), "GRANTED");
    assert.equal(await sqlAs(managerRole, changeScope()), "UNCHANGED");
    assert.equal(await scopeCount(), "1");
    assert.equal(await scopeAuditCount(), "1");
    assert.equal(await sqlAs(backend, viaBackend(operator)), "REPLAYED");
    await roleDenied(managerRole, "UPDATE " + scopeAudit + " SET granted=false");
    await roleDenied(managerRole, "DELETE FROM " + scopeAudit);
    await mustReject("UPDATE " + scopeAudit + " SET granted=false", "object_not_in_prerequisite_state");
    await mustReject("DELETE FROM " + scopeAudit, "object_not_in_prerequisite_state");

    // Revocation is atomic and immediately fences a subsequent replay.
    assert.equal(await sqlAs(managerRole, changeScope(operator, a, false)), "REVOKED");
    assert.equal(await sqlAs(managerRole, changeScope(operator, a, false)), "UNCHANGED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "2");
    assert.equal(await sql("SELECT count(*) FROM " + scopeAudit +
      " WHERE manager_id='" + managerId + "' AND operator_id='" + operator +
      "' AND advertiser_id='" + a + "' AND occurred_at IS NOT NULL"), "2");
    assert.equal(await sql("SELECT count(*) FROM " + scopeAudit + " WHERE granted"), "1");
    await roleDenied(backend, viaBackend(operator));
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_AUDITED_SCOPE_MANAGEMENT_FIXTURE_PASS");

    // Dual control for new grants, replacing the manager's direct capability.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-maker-checker-727.sql"), "utf8"));
    const checker = "tad_scope_checker_fixture";
    const checkerId = id(74);
    await sql("INSERT INTO billing_private_fixture.scope_manager_fixture VALUES ('" +
      checker + "','" + checkerId + "'); INSERT INTO billing_private_fixture.scope_manager_advertiser_fixture (manager_id, advertiser_id) VALUES ('" +
      checkerId + "','" + b + "'); INSERT INTO public.billing_operator_login_fixture (login_role, operator_id) VALUES ('" +
      checker + "','" + checkerId + "')");
    const proposeGrant = (target = operator, owner = a) =>
      "SELECT billing_private_fixture.propose_scope_grant('" + target + "','" + owner + "')";
    const approveGrant = requestId =>
      "SELECT billing_private_fixture.approve_scope_grant('" + requestId + "')";
    const revokeGrant = (target = operator, owner = a) =>
      "SELECT billing_private_fixture.revoke_operator_scope('" + target + "','" + owner + "')";
    const requestTable = "billing_private_fixture.scope_grant_request_fixture";
    const grantState = requestId => sql("SELECT state FROM " + requestTable +
      " WHERE request_id='" + requestId + "'");
    for (const role of [managerRole, checker]) {
      await roleDenied(role, changeScope()); // No direct grant bypass.
      await roleDenied(role, "UPDATE " + requestTable + " SET state='APPROVED'");
      await roleDenied(role, "SELECT billing_private_fixture.lock_scope_pair('" + operator + "','" + a + "')");
    }
    for (const role of [opA, opB, ingest, backend]) {
      await roleDenied(role, proposeGrant());
      await roleDenied(role, approveGrant(id(99)));
      await roleDenied(role, revokeGrant());
    }
    await roleDenied(managerRole, proposeGrant(managerId));
    await roleDenied(checker, proposeGrant(operator, a));
    let pending = await sqlAs(managerRole, proposeGrant());
    assert.match(pending, /^[0-9a-f-]{36}$/);
    assert.equal(await grantState(pending), "PENDING");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "2");
    await roleDenied(managerRole, approveGrant(pending)); // Maker cannot approve.
    await roleDenied(checker, approveGrant(pending)); // Outside scope.
    await roleDenied(backend, viaBackend(operator));
    await sql("INSERT INTO billing_private_fixture.scope_manager_advertiser_fixture (manager_id, advertiser_id) VALUES ('" +
      checkerId + "','" + a + "')");
    const makerScope = "billing_private_fixture.scope_manager_advertiser_fixture WHERE manager_id='" +
      managerId + "' AND advertiser_id='" + a + "'";
    const originalMakerGeneration = await sql("SELECT authorization_generation FROM " + makerScope);
    assert.equal(await sql("SELECT maker_scope_generation FROM " + requestTable +
      " WHERE request_id='" + pending + "'"), originalMakerGeneration);
    for (const role of [managerRole, checker]) {
      await roleDenied(role, "UPDATE " + makerScope.replace(" WHERE ", " SET authorization_generation=gen_random_uuid() WHERE "));
      await roleDenied(role, "UPDATE " + requestTable + " SET maker_scope_generation=gen_random_uuid()");
    }

    // Rolled back scope changes must not rotate the committed generation.
    await sql("BEGIN; DELETE FROM " + makerScope + "; ROLLBACK;");
    assert.equal(await sql("SELECT authorization_generation FROM " + makerScope), originalMakerGeneration);

    await sql("DELETE FROM " + makerScope);
    await roleDenied(checker, approveGrant(pending)); // Maker scope revoked.
    await sql("INSERT INTO billing_private_fixture.scope_manager_advertiser_fixture (manager_id, advertiser_id) VALUES ('" +
      managerId + "','" + a + "')");
    const restoredMakerGeneration = await sql("SELECT authorization_generation FROM " + makerScope);
    assert.notEqual(restoredMakerGeneration, originalMakerGeneration);
    // Same human ID and advertiser do not resurrect an old authorization.
    await roleDenied(checker, approveGrant(pending));
    assert.equal(await grantState(pending), "PENDING");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "2");
    const staleMakerRequest = pending;
    assert.equal(await sqlAs(checker, revokeGrant()), "UNCHANGED");
    assert.equal(await grantState(staleMakerRequest), "CANCELLED");
    await roleDenied(checker, approveGrant(staleMakerRequest));
    pending = await sqlAs(managerRole, proposeGrant());
    assert.notEqual(pending, staleMakerRequest);
    assert.equal(await sql("SELECT maker_scope_generation FROM " + requestTable +
      " WHERE request_id='" + pending + "'"), restoredMakerGeneration);

    // Deprovision/reprovision the beneficiary with no active A grant.
    // The old proposal cannot transfer to the new registry incarnation.
    const beneficiaryRegistry = "public.billing_operator_login_fixture WHERE operator_id='" + operator + "'";
    const initialBeneficiaryGeneration = await sql("SELECT identity_generation FROM " + beneficiaryRegistry);
    assert.equal(await sql("SELECT beneficiary_generation FROM " + requestTable +
      " WHERE request_id='" + pending + "'"), initialBeneficiaryGeneration);
    for (const role of [managerRole, checker, backend, opA]) {
      await roleDenied(role, "UPDATE public.billing_operator_login_fixture SET identity_generation=gen_random_uuid()");
      await roleDenied(role, "UPDATE " + requestTable + " SET beneficiary_generation=gen_random_uuid()");
    }
    await sql("BEGIN; DELETE FROM " + beneficiaryRegistry + "; ROLLBACK;");
    assert.equal(await sql("SELECT identity_generation FROM " + beneficiaryRegistry), initialBeneficiaryGeneration);
    await sql("DELETE FROM " + beneficiaryRegistry);
    await roleDenied(checker, approveGrant(pending));
    await sql("INSERT INTO public.billing_operator_login_fixture (login_role, operator_id) VALUES ('" +
      opA + "','" + operator + "')");
    const restoredBeneficiaryGeneration = await sql("SELECT identity_generation FROM " + beneficiaryRegistry);
    assert.notEqual(restoredBeneficiaryGeneration, initialBeneficiaryGeneration);
    await roleDenied(checker, approveGrant(pending));
    assert.equal(await grantState(pending), "PENDING");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "2");
    const staleBeneficiaryRequest = pending;
    assert.equal(await sqlAs(checker, revokeGrant()), "UNCHANGED");
    assert.equal(await grantState(staleBeneficiaryRequest), "CANCELLED");
    await roleDenied(checker, approveGrant(staleBeneficiaryRequest));
    pending = await sqlAs(managerRole, proposeGrant());
    assert.notEqual(pending, staleBeneficiaryRequest);
    assert.equal(await sql("SELECT beneficiary_generation FROM " + requestTable +
      " WHERE request_id='" + pending + "'"), restoredBeneficiaryGeneration);

    // Failure of effective-grant audit must leave the request pending.
    await sql("ALTER TABLE " + scopeAudit + " ADD CONSTRAINT synthetic_approval_audit_failure CHECK (NOT granted) NOT VALID");
    await assert.rejects(sqlAs(checker, approveGrant(pending)), error => /23514/.test(error.stderr || ""));
    assert.equal(await grantState(pending), "PENDING");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "2");
    await sql("ALTER TABLE " + scopeAudit + " DROP CONSTRAINT synthetic_approval_audit_failure");
    assert.equal(await sqlAs(checker, approveGrant(pending)), "APPROVED");
    assert.equal(await grantState(pending), "APPROVED");
    assert.equal(await scopeCount(), "1");
    assert.equal(await scopeAuditCount(), "3");
    assert.equal(await sql("SELECT count(*) FROM " + requestTable + " WHERE request_id='" +
      pending + "' AND maker_id='" + managerId + "' AND resolved_by='" + checkerId + "'"), "1");
    await roleDenied(checker, approveGrant(pending));
    assert.equal(await sqlAs(backend, viaBackend(operator)), "REPLAYED");
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    await roleDenied(backend, viaBackend(operator));

    // A revocation invalidates pending approvals even if no grant is active.
    const cancelledGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, revokeGrant()), "UNCHANGED");
    assert.equal(await grantState(cancelledGrantRequest), "CANCELLED");
    await roleDenied(checker, approveGrant(cancelledGrantRequest));
    const beneficiary = await sqlAs(managerRole, proposeGrant(checkerId));
    await roleDenied(checker, approveGrant(beneficiary));
    assert.equal(await sqlAs(managerRole, revokeGrant(checkerId)), "UNCHANGED");
    assert.equal(await grantState(beneficiary), "CANCELLED");

    // Race: revoke holds the pair fence before a checker starts approval.
    const raceRequest = await sqlAs(managerRole, proposeGrant());
    const revokeWins = await holdThenRace(managerRole, revokeGrant(), checker, approveGrant(raceRequest));
    assert.equal(revokeWins.holderOutput, "UNCHANGED");
    assert.equal(revokeWins.waiter.ok, false);
    assert.match(revokeWins.waiter.error.stderr || "", /42501/);
    assert.equal(await grantState(raceRequest), "CANCELLED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "4");

    // Expired requests cannot grant access; revoke clears the pending slot.
    const expired = await sqlAs(managerRole, proposeGrant());
    await sql("UPDATE " + requestTable +
      " SET created_at=clock_timestamp()-interval '20 minutes', expires_at=clock_timestamp()-interval '5 minutes' WHERE request_id='" + expired + "'");
    await roleDenied(checker, approveGrant(expired));
    assert.equal(await scopeCount(), "0");
    assert.equal(await sqlAs(managerRole, revokeGrant()), "UNCHANGED");
    assert.equal(await grantState(expired), "CANCELLED");

    // Reverse ordering: an authorized approval commits, then revocation
    // removes its grant. The approved request cannot resurrect the grant.
    const reverseRequest = await sqlAs(managerRole, proposeGrant());
    const approvalWins = await holdThenRace(checker, approveGrant(reverseRequest), managerRole, revokeGrant());
    assert.equal(approvalWins.holderOutput, "APPROVED");
    assert.equal(approvalWins.waiter.ok, true);
    assert.equal(approvalWins.waiter.value, "REVOKED");
    assert.equal(await grantState(reverseRequest), "APPROVED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "6");
    await roleDenied(checker, approveGrant(reverseRequest));
    await roleDenied(backend, viaBackend(operator));
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_MAKER_CHECKER_FIXTURE_PASS");
    console.log("TAD_BILLING_MAKER_SCOPE_GENERATION_FIXTURE_PASS");
    console.log("TAD_BILLING_BENEFICIARY_GENERATION_FIXTURE_PASS");

    // Effective grants must not survive identity removal/reprovision.
    // This isolated extension deliberately does not backfill legacy scope rows.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-active-scope-generation-727.sql"), "utf8"));
    const activeScopeRow = "public.billing_operator_scope_fixture WHERE operator_id='" +
      operator + "' AND advertiser_id='" + a + "'";
    const activeScopeGeneration = () => sql("SELECT identity_generation FROM " + activeScopeRow);
    assert.equal(await sql("SELECT count(*) FROM public.billing_operator_scope_fixture WHERE operator_id='" +
      id(72) + "' AND advertiser_id='" + b + "' AND identity_generation IS NULL"), "1");
    await roleDenied(backend, viaBackend(id(72), b)); // Legacy unbound scope.
    const activeGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(activeGrantRequest)), "APPROVED");
    const priorActiveGeneration = await activeScopeGeneration();
    assert.equal(priorActiveGeneration, await sql("SELECT identity_generation FROM " + beneficiaryRegistry));
    assert.equal(await sqlAs(backend, viaBackend(operator)), "REPLAYED");
    assert.equal(await scopeAuditCount(), "7");

    // Revoke identity concurrently with a backend replay. Prove the wait
    // graph before commit; authorization must be rechecked after the wait.
    const identityRemovalWins = await holdThenRace("postgres", "DELETE FROM " +
      beneficiaryRegistry, backend, viaBackend(operator));
    assert.equal(identityRemovalWins.waiter.ok, false);
    assert.match(identityRemovalWins.waiter.error.stderr || "", /42501: Reconciliation not authorized/);
    assert.equal(await scopeCount(), "1"); // Retained, but ineffective.
    await roleDenied(backend, viaBackend(operator));
    await sql("INSERT INTO public.billing_operator_login_fixture (login_role, operator_id) VALUES ('" +
      opA + "','" + operator + "')");
    const currentActiveGeneration = await sql("SELECT identity_generation FROM " + beneficiaryRegistry);
    assert.notEqual(currentActiveGeneration, priorActiveGeneration);
    assert.equal(await activeScopeGeneration(), priorActiveGeneration);
    await roleDenied(backend, viaBackend(operator));
    await roleDenied(opA, "SELECT public.reconcile_as_operator_fixture('" + backendInvoice +
      "','" + a + "',1,'" + backendEvidence + "')");
    for (const role of [managerRole, checker, backend, opA, ingest]) {
      await roleDenied(role, "UPDATE public.billing_operator_scope_fixture SET identity_generation=gen_random_uuid()");
    }
    assert.equal(await scopeAuditCount(), "7");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");

    // An old row is inert, not automatically converted to a fresh grant.
    // Explicit audited revocation and a new dual-control request are required.
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    const freshActiveRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(freshActiveRequest)), "APPROVED");
    assert.equal(await activeScopeGeneration(), currentActiveGeneration);
    assert.equal(await sqlAs(backend, viaBackend(operator)), "REPLAYED");
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "10");
    await roleDenied(backend, viaBackend(operator));
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_ACTIVE_SCOPE_GENERATION_FIXTURE_PASS");

    // A dedicated financial-session fence is separate from Auth freshness.
    // Bootstrap seeds synthetic sessions; runtime roles cannot enroll them.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-session-fence-727.sql"), "utf8"));
    const financialSessionTable = "billing_private_fixture.financial_session_fixture";
    const financialSessionA = id(901);
    const financialSessionB = id(902);
    const expiredFinancialSession = id(903);
    const staleFinancialSession = id(904);
    const foreignFinancialSession = id(905);
    const seedFinancialSession = (session, actor, generation, interval) =>
      "INSERT INTO " + financialSessionTable +
      " (session_id, operator_id, identity_generation, expires_at) VALUES ('" +
      session + "','" + actor + "','" + generation + "',clock_timestamp()+interval '" + interval + "')";
    const actorGeneration = await sql("SELECT identity_generation FROM " + beneficiaryRegistry);
    const otherActorGeneration = await sql("SELECT identity_generation FROM public.billing_operator_login_fixture WHERE operator_id='" + id(72) + "'");
    await sql(seedFinancialSession(financialSessionA, operator, actorGeneration, "1 hour"));
    await sql(seedFinancialSession(financialSessionB, operator, actorGeneration, "1 hour"));
    await sql(seedFinancialSession(expiredFinancialSession, operator, actorGeneration, "-1 minute"));
    await sql(seedFinancialSession(staleFinancialSession, operator, priorActiveGeneration, "1 hour"));
    await sql(seedFinancialSession(foreignFinancialSession, id(72), otherActorGeneration, "1 hour"));
    const viaFinancialSession = (session, actor = operator, owner = a) =>
      "SELECT billing_private_fixture.reconcile_from_session('" + actor + "','" +
      session + "','" + backendInvoice + "','" + owner + "',1,'" + backendEvidence + "')";
    const revokeFinancialSession = session => "UPDATE " + financialSessionTable +
      " SET revoked_at=clock_timestamp() WHERE session_id='" + session + "'";
    const sessionGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(sessionGrantRequest)), "APPROVED");
    assert.equal(await scopeAuditCount(), "11");

    for (const role of [opA, opB, managerRole, checker, ingest]) {
      await roleDenied(role, viaFinancialSession(financialSessionA));
    }
    await roleDenied(backend, viaBackend(operator));
    await roleDenied(opA, "SELECT public.reconcile_as_operator_fixture('" + backendInvoice +
      "','" + a + "',1,'" + backendEvidence + "')");
    for (const role of [backend, opA, managerRole, checker, ingest]) {
      await roleDenied(role, "SELECT * FROM " + financialSessionTable);
      await roleDenied(role, seedFinancialSession(id(906), operator, actorGeneration, "1 hour"));
      await roleDenied(role, revokeFinancialSession(financialSessionA));
      await roleDenied(role, "UPDATE " + financialSessionTable + " SET revoked_at=NULL");
      await roleDenied(role, "DELETE FROM " + financialSessionTable);
    }
    for (const session of [id(999), expiredFinancialSession, staleFinancialSession, foreignFinancialSession]) {
      await roleDenied(backend, viaFinancialSession(session));
    }
    await roleDenied(backend, viaFinancialSession(financialSessionA, id(72)));
    await roleDenied(backend, viaFinancialSession(financialSessionA, operator, b));
    assert.equal(await sqlAs(backend, viaFinancialSession(financialSessionA)), "REPLAYED");

    // Revocation-first must block then deny; another session stays usable.
    const sessionRevocationWins = await holdThenRace("postgres",
      revokeFinancialSession(financialSessionA), backend, viaFinancialSession(financialSessionA));
    assert.equal(sessionRevocationWins.waiter.ok, false);
    assert.match(sessionRevocationWins.waiter.error.stderr || "", /42501: Financial session not authorized/);
    await roleDenied(backend, viaFinancialSession(financialSessionA));
    assert.equal(await sqlAs(backend, viaFinancialSession(financialSessionB)), "REPLAYED");

    // Reverse order: authorized replay commits before revocation.
    const sessionReplayWins = await holdThenRace(backend, viaFinancialSession(financialSessionB),
      "postgres", revokeFinancialSession(financialSessionB));
    assert.equal(sessionReplayWins.holderOutput, "REPLAYED");
    assert.equal(sessionReplayWins.waiter.ok, true);
    await roleDenied(backend, viaFinancialSession(financialSessionB));
    assert.equal(await scopeCount(), "1"); // Revoking a session does not revoke other grants.
    assert.equal(await sql("SELECT count(*) FROM " + financialSessionTable + " WHERE revoked_at IS NOT NULL"), "2");
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "12");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_FINANCIAL_SESSION_FENCE_FIXTURE_PASS");

    // Separate trusted session lifecycle capabilities. Neither can reconcile.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-session-lifecycle-727.sql"), "utf8"));
    const sessionEnroller = "tad_financial_session_enroll_fixture";
    const sessionRevoker = "tad_financial_session_revoke_fixture";
    const lifecycleSession = id(911);
    const earlyRevocationSession = id(912);
    const enrollmentRaceSession = id(913);
    const reverseEnrollmentSession = id(914);
    const enrollmentExpiry = await sql("SELECT (clock_timestamp()+interval '10 minutes')::text");
    const changedEnrollmentExpiry = await sql("SELECT (clock_timestamp()+interval '11 minutes')::text");
    const longEnrollmentExpiry = await sql("SELECT (clock_timestamp()+interval '1 hour')::text");
    const enrollSession = (session, actor = operator, generation = actorGeneration, expires = enrollmentExpiry) =>
      "SELECT billing_private_fixture.enroll_financial_session('" + session + "','" +
      actor + "','" + generation + "','" + expires + "')";
    const revokeSession = session =>
      "SELECT billing_private_fixture.revoke_financial_session('" + session + "')";
    const sessionRevokedAt = session => sql("SELECT revoked_at::text FROM " +
      financialSessionTable + " WHERE session_id='" + session + "'");
    const lifecycleGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(lifecycleGrantRequest)), "APPROVED");
    assert.equal(await scopeAuditCount(), "13");

    for (const role of [backend, opA, opB, managerRole, checker, ingest]) {
      await roleDenied(role, enrollSession(lifecycleSession));
      await roleDenied(role, revokeSession(lifecycleSession));
    }
    await roleDenied(sessionEnroller, revokeSession(lifecycleSession));
    await roleDenied(sessionRevoker, enrollSession(lifecycleSession));
    for (const role of [sessionEnroller, sessionRevoker]) {
      await roleDenied(role, viaFinancialSession(lifecycleSession));
      await roleDenied(role, "SELECT * FROM " + financialSessionTable);
      await roleDenied(role, seedFinancialSession(lifecycleSession, operator, actorGeneration, "1 hour"));
      await roleDenied(role, "UPDATE " + financialSessionTable + " SET revoked_at=NULL");
      await roleDenied(role, "DELETE FROM " + financialSessionTable);
      await roleDenied(role, "SET ROLE tad_financial_session_enroll_owner_fixture");
      await roleDenied(role, "SET ROLE tad_financial_session_revoke_owner_fixture");
    }
    await roleDenied(sessionEnroller, enrollSession(lifecycleSession, operator, priorActiveGeneration));
    await roleDenied(sessionEnroller, enrollSession(lifecycleSession, operator, actorGeneration, longEnrollmentExpiry));
    assert.equal(await sqlAs(sessionEnroller, enrollSession(lifecycleSession)), "ENROLLED");
    assert.equal(await sqlAs(sessionEnroller, enrollSession(lifecycleSession)), "EXISTING");
    await roleDenied(sessionEnroller, enrollSession(lifecycleSession, operator, actorGeneration, changedEnrollmentExpiry));
    await roleDenied(sessionEnroller, enrollSession(lifecycleSession, id(72), otherActorGeneration));
    assert.equal(await sql("SELECT expires_at::text FROM " + financialSessionTable +
      " WHERE session_id='" + lifecycleSession + "'"), enrollmentExpiry);
    assert.equal(await sqlAs(backend, viaFinancialSession(lifecycleSession)), "REPLAYED");
    assert.equal(await sqlAs(sessionRevoker, revokeSession(lifecycleSession)), "REVOKED");
    const firstRevocation = await sessionRevokedAt(lifecycleSession);
    assert.ok(firstRevocation);
    assert.equal(await sqlAs(sessionRevoker, revokeSession(lifecycleSession)), "UNCHANGED");
    assert.equal(await sessionRevokedAt(lifecycleSession), firstRevocation);
    await roleDenied(sessionEnroller, enrollSession(lifecycleSession));
    await roleDenied(backend, viaFinancialSession(lifecycleSession));

    // An event received before enrollment also irrevocably fences that ID.
    assert.equal(await sqlAs(sessionRevoker, revokeSession(earlyRevocationSession)), "REVOKED");
    assert.equal(await sqlAs(sessionRevoker, revokeSession(earlyRevocationSession)), "UNCHANGED");
    assert.equal(await sql("SELECT count(*) FROM " + financialSessionTable +
      " WHERE session_id='" + earlyRevocationSession + "' AND operator_id IS NULL AND revoked_at IS NOT NULL"), "1");
    await roleDenied(sessionEnroller, enrollSession(earlyRevocationSession));
    await roleDenied(backend, viaFinancialSession(earlyRevocationSession));

    const earlyRevocationWins = await holdThenRace(sessionRevoker, revokeSession(enrollmentRaceSession),
      sessionEnroller, enrollSession(enrollmentRaceSession));
    assert.equal(earlyRevocationWins.holderOutput, "REVOKED");
    assert.equal(earlyRevocationWins.waiter.ok, false);
    assert.match(earlyRevocationWins.waiter.error.stderr || "", /42501: Financial session enrollment denied/);
    await roleDenied(backend, viaFinancialSession(enrollmentRaceSession));

    const enrollmentWins = await holdThenRace(sessionEnroller, enrollSession(reverseEnrollmentSession),
      sessionRevoker, revokeSession(reverseEnrollmentSession));
    assert.equal(enrollmentWins.holderOutput, "ENROLLED");
    assert.equal(enrollmentWins.waiter.ok, true);
    assert.equal(enrollmentWins.waiter.value, "REVOKED");
    await roleDenied(sessionEnroller, enrollSession(reverseEnrollmentSession));
    await roleDenied(backend, viaFinancialSession(reverseEnrollmentSession));

    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "14");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_FINANCIAL_SESSION_LIFECYCLE_FIXTURE_PASS");

    // Model the Auth authority separately from local financial sessions.
    // Internal operator UUIDs intentionally differ from Supabase user UUIDs.
    await sql(fs.readFileSync(path.join(api,
      "../../docs/architecture/fixtures/billing-reconciliation-auth-binding-727.sql"), "utf8"));
    const authBindingTable = "billing_private_fixture.auth_operator_binding_fixture";
    const authAuthorityTable = "billing_private_fixture.auth_session_authority_fixture";
    const authUserA = id(920), authUserB = id(921);
    const authSessionGood = id(922), authSessionOther = id(923);
    const authSessionExpired = id(924), authSessionNoLocal = id(925);
    const authSessionLocalRevoked = id(926), authSessionNoAuthority = id(927);
    const authBoundExpiry = await sql("SELECT (clock_timestamp()+interval '10 minutes')::text");
    const seedAuthAuthority = (session, authUser, interval = "10 minutes") =>
      "INSERT INTO " + authAuthorityTable + " VALUES ('" + session + "','" +
      authUser + "',clock_timestamp()+interval '" + interval + "')";
    const viaAuthBinding = (session, authUser = authUserA, owner = a) =>
      "SELECT billing_private_fixture.reconcile_from_auth_session('" + authUser + "','" +
      session + "','" + backendInvoice + "','" + owner + "',1,'" + backendEvidence + "')";
    await sql("INSERT INTO " + authBindingTable + " VALUES ('" + authUserA + "','" +
      operator + "','" + actorGeneration + "'),('" + authUserB + "','" +
      id(72) + "','" + otherActorGeneration + "')");
    for (const session of [authSessionGood, authSessionOther, authSessionExpired,
      authSessionLocalRevoked, authSessionNoAuthority]) {
      assert.equal(await sqlAs(sessionEnroller, enrollSession(session, operator,
        actorGeneration, authBoundExpiry)), "ENROLLED");
    }
    await sql(seedAuthAuthority(authSessionGood, authUserA));
    await sql(seedAuthAuthority(authSessionOther, authUserB));
    await sql(seedAuthAuthority(authSessionExpired, authUserA, "-1 minute"));
    await sql(seedAuthAuthority(authSessionNoLocal, authUserA));
    await sql(seedAuthAuthority(authSessionLocalRevoked, authUserA));
    assert.equal(await sqlAs(sessionRevoker, revokeSession(authSessionLocalRevoked)), "REVOKED");
    const authBoundGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(authBoundGrantRequest)), "APPROVED");
    assert.equal(await scopeAuditCount(), "15");

    // All local financial sessions above belong to operator A. A source
    // session for B, an expired/missing source, or missing local grant cannot pass.
    for (const session of [authSessionOther, authSessionExpired, authSessionNoLocal,
      authSessionLocalRevoked, authSessionNoAuthority]) {
      await roleDenied(backend, viaAuthBinding(session));
    }
    await roleDenied(backend, viaAuthBinding(authSessionGood, authUserB));
    await roleDenied(backend, viaAuthBinding(authSessionGood, operator));
    await roleDenied(backend, viaAuthBinding(authSessionGood, authUserA, b));
    await roleDenied(backend, viaFinancialSession(authSessionGood)); // Old entrypoint.
    for (const role of [opA, opB, managerRole, checker, ingest, sessionEnroller, sessionRevoker]) {
      await roleDenied(role, viaAuthBinding(authSessionGood));
    }
    for (const role of [backend, sessionEnroller, sessionRevoker, managerRole, checker, opA, ingest]) {
      await roleDenied(role, "SELECT * FROM " + authBindingTable);
      await roleDenied(role, "UPDATE " + authBindingTable + " SET identity_generation=gen_random_uuid()");
      await roleDenied(role, "SELECT * FROM " + authAuthorityTable);
      await roleDenied(role, seedAuthAuthority(id(928), authUserA));
      await roleDenied(role, "DELETE FROM " + authAuthorityTable);
    }

    // A stale identity binding must fail even with a current local grant.
    await sql("UPDATE " + authBindingTable + " SET identity_generation='" +
      priorActiveGeneration + "' WHERE auth_user_id='" + authUserA + "'");
    await roleDenied(backend, viaAuthBinding(authSessionGood));
    await sql("UPDATE " + authBindingTable + " SET identity_generation='" +
      actorGeneration + "' WHERE auth_user_id='" + authUserA + "'");
    assert.equal(await sqlAs(backend, viaAuthBinding(authSessionGood)), "REPLAYED");

    // Model source sign-out while the local financial record is still active.
    // The source-row lock is held until the financial transaction ends.
    const removeAuthSource = "DELETE FROM " + authAuthorityTable +
      " WHERE session_id='" + authSessionGood + "'";
    const authSignoutWins = await holdThenRace("postgres", removeAuthSource,
      backend, viaAuthBinding(authSessionGood));
    assert.equal(authSignoutWins.waiter.ok, false);
    assert.match(authSignoutWins.waiter.error.stderr || "", /42501: Auth session not authorized/);
    assert.equal(await sql("SELECT count(*) FROM " + financialSessionTable +
      " WHERE session_id='" + authSessionGood + "' AND revoked_at IS NULL"), "1");
    await roleDenied(backend, viaAuthBinding(authSessionGood));
    // Even a duplicate enrollment cannot recreate a missing source session.
    assert.equal(await sqlAs(sessionEnroller, enrollSession(authSessionGood, operator,
      actorGeneration, authBoundExpiry)), "EXISTING");
    await roleDenied(backend, viaAuthBinding(authSessionGood));
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "16");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    console.log("TAD_BILLING_AUTH_SESSION_BINDING_FIXTURE_PASS");

    // Exercise the actual TypeScript bridge and Auth adapter with a real pg
    // pool. The Auth HTTP transport remains synthetic; no live Auth calls.
    const { Pool } = require("pg");
    const { createClient } = require("@supabase/supabase-js");
    const jwt = require("jsonwebtoken");
    const { randomBytes } = require("node:crypto");
    const { ReconciliationAdminIdentityAdapter } = require("../src/modules/auth/reconciliation-admin-identity.adapter.ts");
    const { ReconciliationRequestBridge, RECONCILE_FIXTURE_SQL } =
      require("../src/modules/auth/reconciliation-request-bridge.ts");
    const poolSession = id(930);
    const poolSessionB = id(931);
    const poolExpiry = await sql("SELECT (clock_timestamp()+interval '10 minutes')::text");
    assert.equal(await sqlAs(sessionEnroller, enrollSession(poolSession, operator,
      actorGeneration, poolExpiry)), "ENROLLED");
    assert.equal(await sqlAs(sessionEnroller, enrollSession(poolSessionB, id(72),
      otherActorGeneration, poolExpiry)), "ENROLLED");
    await sql(seedAuthAuthority(poolSession, authUserA));
    await sql(seedAuthAuthority(poolSessionB, authUserB));
    const poolGrantRequest = await sqlAs(managerRole, proposeGrant());
    assert.equal(await sqlAs(checker, approveGrant(poolGrantRequest)), "APPROVED");
    assert.equal(await scopeAuditCount(), "17");

    // Preserve the replay-only baseline, then create one new synthetic
    // invoice and verified attempt through the existing fixture contracts.
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), backendCount);
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), backendPeriod);
    const bridgeConfirmationInvoice = id(68);
    const bridgeConfirmationToken = id(85);
    const bridgeConfirmationEvidence = "fixture-bridge-confirmation-68";
    assert.deepEqual(await invoke(first, 68, new Date(backendPeriod)), {
      invoiceId: bridgeConfirmationInvoice, replayed: false,
    });
    assert.equal(await sql(claim(bridgeConfirmationInvoice, bridgeConfirmationToken, t0)), "t");
    assert.equal(await sql(startSend(bridgeConfirmationInvoice, bridgeConfirmationToken, t1)), "t");
    assert.equal(await sql(recover(bridgeConfirmationInvoice, t5)), "t");
    await sqlAs(ingest, registerEvidence(bridgeConfirmationInvoice, 1,
      bridgeConfirmationToken, bridgeConfirmationEvidence));
    const bridgeConfirmationCount = await sql("SELECT count(*) FROM public.invoices");
    assert.equal(Number(bridgeConfirmationCount), Number(backendCount) + 1);
    const bridgeConfirmationPeriod = (await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString();
    const bridgeInvoiceSnapshot = await first.invoice.findUniqueOrThrow({ where: { id: bridgeConfirmationInvoice } });
    assert.equal(bridgeInvoiceSnapshot.totalAmount, 10620);
    const bridgeDeliveryTerms = await terms(bridgeConfirmationInvoice);
    assert.equal(await state(bridgeConfirmationInvoice), "UNCERTAIN:1");
    assert.equal(await auditCount(bridgeConfirmationInvoice), "0");

    // Explicit generated socket/database/user, never a production DSN.
    // One pinned connection proves reuse; a second is used only for the race.
    const restrictedPool = new Pool({
      host: socket, port: 5432, database: db, user: backend,
      password: "", ssl: false, max: 2,
      connectionTimeoutMillis: 5000, statement_timeout: 5000,
      application_name: "tad_727_bridge_fixture",
    });
    let restrictedClient;
    try {
      // Keep the same physical session even after a rejected statement.
      // All bridge queries are single autocommit statements, never BEGIN.
      restrictedClient = await restrictedPool.connect();
      const who = await restrictedClient.query("SELECT current_user, session_user, current_database() AS database, pg_backend_pid() AS pid");
      assert.equal(who.rows.length, 1);
      assert.equal(who.rows[0].current_user, backend);
      assert.equal(who.rows[0].session_user, backend);
      assert.equal(who.rows[0].database, db);
      const poolPid = who.rows[0].pid;
      for (const forbidden of [
        "SELECT * FROM public.invoices",
        "SELECT * FROM " + financialSessionTable,
        "SELECT * FROM " + authAuthorityTable,
        "SET ROLE tad_reconcile_owner_fixture",
        viaFinancialSession(poolSession),
      ]) {
        await assert.rejects(restrictedClient.query(forbidden), error => error.code === "42501");
      }

      const signingKey = randomBytes(32);
      const tokenA = jwt.sign({ sub: authUserA, session_id: poolSession, role: "authenticated" },
        signingKey, { audience: "authenticated", expiresIn: "5m" });
      const tokenB = jwt.sign({ sub: authUserB, session_id: poolSessionB, role: "authenticated" },
        signingKey, { audience: "authenticated", expiresIn: "5m" });
      let authCalls = 0, databaseCalls = 0, currentRole = "ADMIN";
      const authClient = createClient("https://reconciliation.invalid", "fixture-public-key", {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        global: { fetch: async (input, init) => {
          assert.equal(String(input), "https://reconciliation.invalid/auth/v1/user");
          authCalls++;
          const authorization = new Headers(init?.headers).get("Authorization");
          const authId = authorization === "Bearer " + tokenA ? authUserA :
            authorization === "Bearer " + tokenB ? authUserB : null;
          if (!authId) return new Response(JSON.stringify({ code: "bad_jwt", message: "fixture denial" }),
            { status: 401, headers: { "Content-Type": "application/json" } });
          return new Response(JSON.stringify({
            id: authId, aud: "authenticated", role: "authenticated", is_anonymous: false,
            app_metadata: { role: currentRole }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z",
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        } },
      });
      const identityAdapter = new ReconciliationAdminIdentityAdapter({
        getAnonClient: () => authClient,
        getClient: () => { throw new Error("Privileged Auth client forbidden"); },
      });
      const bridge = new ReconciliationRequestBridge(identityAdapter, {
        query: async (statement, parameters) => {
          assert.equal(statement, RECONCILE_FIXTURE_SQL);
          databaseCalls++;
          return restrictedClient.query(statement, parameters);
        },
      });
      const bridgeRequest = (token, authId) => ({
        headers: { authorization: "Bearer " + token },
        rawHeaders: ["Authorization", "Bearer " + token],
        user: { id: authId, role: "ADMIN", email: "", entityId: id(999) },
      });
      const requestA = bridgeRequest(tokenA, authUserA);
      const requestB = bridgeRequest(tokenB, authUserB);
      const bridgeBody = { advertiserId: a, attempt: 1, evidenceRef: backendEvidence };
      const replayDecision = { kind: "replayed", status: 200 };
      const unavailableDecision = { kind: "denied", status: 404 };
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice, bridgeBody), replayDecision);
      assert.deepEqual(await bridge.reconcile(requestB, backendInvoice, bridgeBody), unavailableDecision);
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice, bridgeBody), replayDecision);
      const afterReuse = await restrictedClient.query("SELECT pg_backend_pid() AS pid, current_user");
      assert.equal(afterReuse.rows[0].pid, poolPid);
      assert.equal(afterReuse.rows[0].current_user, backend);

      // An authorized tenant cannot distinguish a missing foreign resource.
      assert.deepEqual(await bridge.reconcile(requestA, id(999), bridgeBody), unavailableDecision);
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice,
        { ...bridgeBody, advertiserId: b }), unavailableDecision);
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice,
        { ...bridgeBody, evidenceRef: "fixture-missing" }), { kind: "denied", status: 409 });
      const beforeDenials = databaseCalls;
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice,
        { ...bridgeBody, actor: operator }), { kind: "denied", status: 400 });
      currentRole = "ADVERTISER";
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice, bridgeBody),
        { kind: "denied", status: 403 });
      currentRole = "ADMIN";
      assert.equal(databaseCalls, beforeDenials);
      // First confirmation must be atomic, not just an authorized replay.
      const firstConfirmationBody = { ...bridgeBody, evidenceRef: bridgeConfirmationEvidence };
      const authBeforeConfirmation = authCalls;
      const dbBeforeConfirmation = databaseCalls;
      assert.deepEqual(await bridge.reconcile(requestB, bridgeConfirmationInvoice,
        firstConfirmationBody), unavailableDecision);
      assert.deepEqual(await bridge.reconcile(requestA, bridgeConfirmationInvoice,
        { ...firstConfirmationBody, evidenceRef: "fixture-missing" }), { kind: "denied", status: 409 });
      assert.equal(await state(bridgeConfirmationInvoice), "UNCERTAIN:1");
      assert.equal(await auditCount(bridgeConfirmationInvoice), "0");

      // The existing SQL inserts the audit BEFORE updating delivery status.
      // Force that update to fail and verify that neither write commits.
      await sql("ALTER TABLE public.billing_delivery_fixture ADD CONSTRAINT synthetic_bridge_confirmation_failure " +
        "CHECK (invoice_id <> '" + bridgeConfirmationInvoice + "'::uuid OR status <> 'SENT')");
      try {
        assert.deepEqual(await bridge.reconcile(requestA, bridgeConfirmationInvoice,
          firstConfirmationBody), { kind: "denied", status: 503 });
        assert.equal(await state(bridgeConfirmationInvoice), "UNCERTAIN:1");
        assert.equal(await auditCount(bridgeConfirmationInvoice), "0");
      } finally {
        await sql("ALTER TABLE public.billing_delivery_fixture DROP CONSTRAINT synthetic_bridge_confirmation_failure");
      }

      // Two physical sessions and one observed lock barrier, not a sleep.
      const contenderClient = await restrictedPool.connect();
      let confirmationWaiters = [];
      try {
        const contenderWho = await contenderClient.query("SELECT current_user, session_user, pg_backend_pid() AS pid");
        assert.equal(contenderWho.rows[0].current_user, backend);
        assert.equal(contenderWho.rows[0].session_user, backend);
        const contenderPid = contenderWho.rows[0].pid;
        assert.notEqual(contenderPid, poolPid);
        const contenderBridge = new ReconciliationRequestBridge(identityAdapter, {
          query: async (statement, parameters) => {
            assert.equal(statement, RECONCILE_FIXTURE_SQL);
            databaseCalls++;
            return contenderClient.query(statement, parameters);
          },
        });
        await first.$transaction(async tx => {
          // Trusted fixture-only transaction holds the delivery row until
          // both real bridge requests have reached the PostgreSQL lock.
          await tx.$queryRaw`SELECT invoice_id FROM public.billing_delivery_fixture WHERE invoice_id = ${bridgeConfirmationInvoice}::uuid FOR UPDATE`;
          confirmationWaiters = [
            settled(bridge.reconcile(requestA, bridgeConfirmationInvoice, firstConfirmationBody)),
            settled(contenderBridge.reconcile(requestA, bridgeConfirmationInvoice, firstConfirmationBody)),
          ];
          await waitUntil("SELECT count(*)=2 FROM pg_stat_activity WHERE pid IN (" +
            poolPid + "," + contenderPid + ") AND cardinality(pg_blocking_pids(pid)) > 0",
          "Both bridge confirmations did not contend on the held delivery row");
        }, { timeout: 10000 });
        const confirmationResults = await Promise.all(confirmationWaiters);
        assert.deepEqual(confirmationResults.map(result => result.ok && result.value.kind).sort(),
          ["confirmed", "replayed"]);
        for (const result of confirmationResults) {
          assert.ok(result.ok);
          assert.equal(result.value.status, 200);
        }
      } finally {
        await Promise.all(confirmationWaiters);
        contenderClient.release(true);
      }
      assert.equal(await state(bridgeConfirmationInvoice), "SENT:1");
      assert.equal(await auditCount(bridgeConfirmationInvoice), "1");
      assert.equal(await sql("SELECT attempt_count || ':' || operator_id || ':' || evidence_ref " +
        "FROM public.billing_reconciliation_fixture WHERE invoice_id='" + bridgeConfirmationInvoice + "'"),
      "1:" + operator + ":" + bridgeConfirmationEvidence);
      const confirmedAudit = await sql("SELECT confirmed_at::text FROM public.billing_reconciliation_fixture WHERE invoice_id='" + bridgeConfirmationInvoice + "'");
      assert.ok(confirmedAudit);
      assert.deepEqual(await bridge.reconcile(requestA, bridgeConfirmationInvoice,
        firstConfirmationBody), replayDecision);
      assert.equal(await sql("SELECT confirmed_at::text FROM public.billing_reconciliation_fixture WHERE invoice_id='" + bridgeConfirmationInvoice + "'"), confirmedAudit);
      assert.equal(authCalls - authBeforeConfirmation, 6);
      assert.equal(databaseCalls - dbBeforeConfirmation, 6);

      // Simulate an Auth service that still returns ADMIN for an old JWT:
      // the authoritative source session is removed before the real SQL call.
      await sql("DELETE FROM " + authAuthorityTable + " WHERE session_id='" + poolSession + "'");
      assert.deepEqual(await bridge.reconcile(requestA, backendInvoice, bridgeBody), unavailableDecision);
      assert.deepEqual(await bridge.reconcile(requestA, bridgeConfirmationInvoice,
        firstConfirmationBody), unavailableDecision);
      assert.equal(authCalls, 16);
      assert.equal(databaseCalls, 14);
    } finally {
      if (restrictedClient) restrictedClient.release(true);
      await restrictedPool.end();
    }
    assert.equal(await sqlAs(managerRole, revokeGrant()), "REVOKED");
    assert.equal(await scopeCount(), "0");
    assert.equal(await scopeAuditCount(), "18");
    assert.equal(await auditCount(backendInvoice), "1");
    assert.equal(await state(backendInvoice), "SENT:1");
    assert.equal(await deliverBillingFixture(first, request(67), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await deliverBillingFixture(first, request(68), ports), "NOT_CLAIMED");
    assert.equal(sends, 4);
    assert.equal(await sql("SELECT count(*) FROM public.invoices"), bridgeConfirmationCount);
    assert.equal((await first.invoice.findUniqueOrThrow({ where: { id: backendInvoice } })).totalAmount, 10620);
    assert.deepEqual(await first.invoice.findUniqueOrThrow({ where: { id: bridgeConfirmationInvoice } }), bridgeInvoiceSnapshot);
    assert.equal(await terms(bridgeConfirmationInvoice), bridgeDeliveryTerms);
    assert.equal(await attempts(bridgeConfirmationInvoice), "1");
    assert.equal(await auditCount(bridgeConfirmationInvoice), "1");
    assert.equal(await state(bridgeConfirmationInvoice), "SENT:1");
    assert.equal((await first.advertiserSubscription.findUniqueOrThrow({ where: { id: prismaSub } })).nextBillingDate.toISOString(), bridgeConfirmationPeriod);
    console.log("TAD_BILLING_RESTRICTED_PG_BRIDGE_FIXTURE_PASS");
    console.log("TAD_BILLING_FIRST_CONFIRMATION_E2E_FIXTURE_PASS");














  } finally {
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    try {
      await docker(["stop", "--time", "10", name]);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm", "-f", name]);
        throw error;
      }
    } finally {
      fs.rmdirSync(socket);
      fs.rmdirSync(directory);
    }
    for (const result of disconnected) {
      if (result.status === "rejected") throw result.reason;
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
