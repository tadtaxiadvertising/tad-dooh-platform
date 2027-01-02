"use strict";

// Exercise the real FinanceService and generated Prisma client against a disposable
// PostgreSQL database. Never read an ambient DATABASE_URL or external database.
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
const schema = path.join(api, "prisma/schema.prisma");
const db = "tad_finance_payroll_fixture";
const container = "tad-finance-payroll-" + randomUUID();

function docker(args, timeout = 20000) {
  return exec("docker", ["--host", "unix:///var/run/docker.sock", ...args],
    { timeout, maxBuffer: 4 * 1024 * 1024 });
}

async function sql(statement) {
  const result = await docker(["exec", container, "psql", "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-c", statement]);
  return result.stdout.trim();
}

async function waitReady() {
  const deadline = Date.now() + 60000;
  do {
    try {
      if (await sql("SELECT current_database() || ':' || current_setting('listen_addresses')") === db + ":*") return;
    } catch { /* PostgreSQL is still initializing. */ }
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error("Fixture PostgreSQL did not become ready");
}

function selectFixtureDDL(full) {
  const statements = full.split(";").map(part =>
    part.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").trim()
  ).filter(Boolean);
  const tables = ["drivers", "payroll_payments", "financial_transactions", "wallets"];
  const selected = [];
  for (const type of ['CREATE TYPE "SystemStatus" AS ENUM', 'CREATE TYPE "Currency" AS ENUM']) {
    const matches = statements.filter(statement => statement.startsWith(type));
    assert.equal(matches.length, 1, "Missing generated enum " + type);
    selected.push(matches[0]);
  }
  for (const table of tables) {
    const matches = statements.filter(statement => statement.startsWith('CREATE TABLE "' + table + '" ('));
    assert.equal(matches.length, 1, "Missing generated table " + table);
    selected.push(matches[0]);
  }
  for (const statement of statements) {
    const index = statement.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
    if (index && tables.includes(index[1])) selected.push(statement);
    const fk = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT .* REFERENCES "([^"]+)"/);
    if (fk && tables.includes(fk[1]) && tables.includes(fk[2])) selected.push(statement);
  }
  assert.ok(selected.some(s => s.startsWith("CREATE UNIQUE INDEX") &&
    s.includes(' ON "payroll_payments"("driver_id", "month", "year")')),
  "Missing generated payroll period unique constraint");
  assert.ok(selected.some(s => s.startsWith("CREATE UNIQUE INDEX") &&
    s.includes(' ON "wallets"("driver_id_text_217")')),
  "Missing generated wallet driver unique constraint");
  return selected.join(";\n") + ";";
}

function twoPartyBarrier() {
  let arrivals = 0;
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  return async function wait() {
    arrivals++;
    if (arrivals === 2) release();
    await ready;
  };
}

function gatedPrisma(client, waitAtPayrollRead, afterWalletWrite) {
  return new Proxy(client, {
    get(target, property) {
      if (property === "$transaction") {
        return (callback, ...args) => target.$transaction(tx => {
          const payrollPayment = new Proxy(tx.payrollPayment, {
            get(delegate, method) {
              const value = Reflect.get(delegate, method, delegate);
              if (method === "findUnique") {
                return async (...params) => {
                  const row = await value.apply(delegate, params);
                  await waitAtPayrollRead();
                  return row;
                };
              }
              return typeof value === "function" ? value.bind(delegate) : value;
            },
          });
          const wallet = new Proxy(tx.wallet, {
            get(delegate, method) {
              const value = Reflect.get(delegate, method, delegate);
              if (method === "upsert") {
                return async (...params) => {
                  const row = await value.apply(delegate, params);
                  await afterWalletWrite();
                  return row;
                };
              }
              return typeof value === "function" ? value.bind(delegate) : value;
            },
          });
          return callback(new Proxy(tx, {
            get(transaction, method) {
              if (method === "payrollPayment") return payrollPayment;
              if (method === "wallet") return wallet;
              const value = Reflect.get(transaction, method, transaction);
              return typeof value === "function" ? value.bind(transaction) : value;
            },
          }));
        }, ...args);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

// Synchronous, non-sensitive breadcrumbs survive abrupt native termination.
function stage(label) {
  fs.writeSync(2, "TAD_PAYROLL_STAGE " + label + "\n");
}

async function verify() {
  stage("runtime node=" + process.version + " platform=" + process.platform + " arch=" + process.arch);
  stage("fixture-directory-start");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-finance-payroll-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  const clients = [];
  try {
    stage("container-start");
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", container,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    stage("container-started");
    await waitReady();
    stage("postgres-ready");

    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    stage("prisma-import-start");
    const { PrismaClient, Prisma } = require("@prisma/client");
    stage("prisma-imported client=" + (Prisma?.prismaVersion?.client ?? "unknown") +
      " engine=" + (Prisma?.prismaVersion?.engine ?? "unknown"));
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    const [first, second] = clients;
    stage("clients-created");
    stage("first-client-connect-start");
    await first.$connect();
    stage("first-client-connected");
    stage("fixture-identity-query-start");
    const identity = await first.$queryRawUnsafe(
      "SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    assert.deepEqual(identity, [{ db, socket: true }], "Refusing non-fixture or TCP connection");

    stage("fixture-identity-verified");
    const prismaCli = require.resolve("prisma/build/index.js");
    stage("schema-diff-start");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff",
      "--from-empty", "--to-schema-datamodel", schema, "--script"],
    { cwd: api, env: { ...process.env, DATABASE_URL: url.href }, timeout: 60000,
      maxBuffer: 4 * 1024 * 1024 });
    stage("schema-diff-complete");
    await sql(selectFixtureDDL(diff.stdout));
    stage("fixture-ddl-applied");

    require("reflect-metadata");
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    stage("service-load-start");
    const { FinanceService } = require("../src/modules/finance/finance.service.ts");
    stage("service-loaded");
    const notifications = [];
    function service(client, wait = async () => {}, afterWalletWrite = async () => {}) {
      const notificationSink = {
        async sendDriverNotification(...args) { notifications.push(args); },
      };
      const instance = new FinanceService(
        gatedPrisma(client, wait, afterWalletWrite), {}, {}, {}, notificationSink, {});
      return instance;
    }
    async function driver(isSimulated = false) {
      return first.driver.create({ data: {
        isSimulated,
        fullName: "Synthetic Payroll Driver",
        phone: "809" + String(Math.floor(Math.random() * 10000000)).padStart(7, "0"),
      } });
    }
    async function payroll(driverId, amount, status = "PENDING", referenceNum = null) {
      return first.payrollPayment.create({ data: {
        driverId, amount, month: 11, year: 2026, status, referenceNum,
      } });
    }
    const invoke = (instance, driverId) =>
      instance.processPayment(driverId, 11, 2026, "fixture-client-reference");
    const expectConflict = error => error && typeof error.getStatus === "function" &&
      error.getStatus() === 409;

    const failures = [];
    async function runCase(label, operation) {
      stage("case-start " + label);
      try {
        await operation();
        stage("case-complete " + label);
      } catch (error) {
        failures.push(label + ": " + (error?.stack || error?.message || String(error)));
        console.error("FAIL " + label + ": " + error.message);
      }
    }

    // No persisted payroll means no payment; calculation must not create one.
    await runCase("missing payroll", async () => {
      const person = await driver();
      const instance = service(first);
      let calculations = 0;
      instance.calculateMonthlyPayroll = async () => { calculations++; return []; };
      await assert.rejects(invoke(instance, person.id));
      assert.equal(calculations, 0, "Payment path must not recalculate or create payroll");
      assert.equal(await first.payrollPayment.count({ where: { driverId: person.id } }), 0);
      console.log("PASS missing payroll is rejected without calculation or creation");
    });

    // Existing simulated payroll is historical evidence, not a payable balance.
    await runCase("simulated pending concurrent settlement", async () => {
      const person = await driver(true);
      const record = await payroll(person.id, 875.25);
      const beforeNotifications = notifications.length;
      const wait = twoPartyBarrier();
      const outcomes = await Promise.allSettled([
        invoke(service(first, wait), person.id),
        invoke(service(second, wait), person.id),
      ]);
      assert.ok(outcomes.every(row =>
        row.status === "rejected" && expectConflict(row.reason)),
      "Both simulated settlement attempts must reject with HTTP 409");
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({
        where: { id: record.id },
      }), record, "Rejected settlement must preserve the complete payroll row");
      assert.equal(await first.financialTransaction.count({
        where: { entityId: person.id },
      }), 0);
      assert.equal(await first.wallet.count({ where: { driverId: person.id } }), 0);
      assert.equal(notifications.length, beforeNotifications);
      console.log("PASS simulated pending payroll remains unchanged under concurrent attempts");
    });

    await runCase("simulation flag changes after payroll read", async () => {
      const person = await driver();
      const record = await payroll(person.id, 500);
      const beforeNotifications = notifications.length;
      let flipped = false;
      const instance = service(first, async () => {
        if (!flipped) {
          flipped = true;
          await second.driver.update({
            where: { id: person.id }, data: { isSimulated: true },
          });
        }
      });
      await assert.rejects(invoke(instance, person.id), expectConflict);
      assert.ok(flipped);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({
        where: { id: record.id },
      }), record);
      assert.equal(await first.financialTransaction.count({
        where: { entityId: person.id },
      }), 0);
      assert.equal(await first.wallet.count({ where: { driverId: person.id } }), 0);
      assert.equal(notifications.length, beforeNotifications);
      console.log("PASS eligibility is checked after the initial payroll read");
    });

    await runCase("driver eligibility locked until settlement commit", async () => {
      const person = await driver();
      const record = await payroll(person.id, 500);
      const beforeNotifications = notifications.length;
      let lockChecked = false;
      const instance = service(first, async () => {}, async () => {
        // An ordinary non-key UPDATE requires a conflicting row lock.
        await assert.rejects(
          second.$queryRaw`SELECT "id" FROM "drivers" WHERE "id" = ${person.id} FOR NO KEY UPDATE NOWAIT`,
          error => error?.code === "P2010" && error?.meta?.code === "55P03",
        );
        lockChecked = true;
      });
      const result = await invoke(instance, person.id);
      assert.ok(lockChecked);
      assert.equal(result.id, record.id);
      assert.equal(result.status, "PAID");
      assert.equal(await first.financialTransaction.count({
        where: { entityId: person.id },
      }), 1);
      assert.equal((await first.wallet.findUniqueOrThrow({
        where: { driverId: person.id },
      })).availableBalance, 500);
      assert.equal(notifications.length, beforeNotifications + 1);
      // The row lock must be released after commit.
      await second.driver.update({
        where: { id: person.id }, data: { isSimulated: true },
      });
      const replay = await invoke(service(second), person.id);
      assert.deepEqual(replay, result);
      assert.equal(notifications.length, beforeNotifications + 1);
      console.log("PASS driver eligibility lock spans settlement, PAID replay stays read-only");
    });

    // Persisted PayrollPayment.amount is authoritative, not a fresh calculation.
    await runCase("persisted amount", async () => {
      const person = await driver();
      const persistedAmount = 1234.56;
      await payroll(person.id, persistedAmount);
      const instance = service(first);
      instance.calculateMonthlyPayroll = async () => [{
        driverId: person.id, totalAmount: 99999, activeAds: 99, gpsPoints: 99,
        driverName: "Wrong recalculated value", currency: "DOP",
        penaltyApplied: false, penaltyPercentage: 0,
      }];
      const result = await invoke(instance, person.id);
      assert.equal(result.amount, persistedAmount);
      assert.match(result.referenceNum, /^PAY-2611-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal((await invoke(instance, person.id)).referenceNum, result.referenceNum);
      const ledger = await first.financialTransaction.findMany({ where: { entityId: person.id } });
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].amount, persistedAmount);
      assert.equal(ledger[0].reference, result.referenceNum);
      assert.equal((await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } })).availableBalance,
        persistedAmount);
      console.log("PASS payment uses the persisted payroll amount for record, ledger and wallet");
    });

    // Force both independent transactions to observe PENDING before either claims it.
    await runCase("concurrent claim", async () => {
      const person = await driver();
      const persistedAmount = 875.25;
      await payroll(person.id, persistedAmount);
      const notificationCountBeforeRace = notifications.length;
      const wait = twoPartyBarrier();
      const a = service(first, wait);
      const b = service(second, wait);
      for (const instance of [a, b]) {
        instance.calculateMonthlyPayroll = async () => [{
          driverId: person.id, totalAmount: 99999, activeAds: 1, gpsPoints: 0,
          driverName: "Synthetic Driver", currency: "DOP",
          penaltyApplied: false, penaltyPercentage: 0,
        }];
      }
      const outcomes = await Promise.allSettled([
        invoke(a, person.id), invoke(b, person.id),
      ]);
      assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 2);
      const payment = await first.payrollPayment.findUniqueOrThrow({
        where: { driverId_month_year: { driverId: person.id, month: 11, year: 2026 } },
      });
      const ledger = await first.financialTransaction.findMany({ where: { entityId: person.id } });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      assert.equal(payment.status, "PAID");
      assert.equal(ledger.length, 1, "Concurrent administrators must create one ledger row");
      assert.equal(ledger[0].amount, persistedAmount);
      assert.equal(wallet.availableBalance, persistedAmount, "Wallet must receive one credit");
      assert.equal(notifications.length - notificationCountBeforeRace, 1,
        "Only the winning claim may notify");
      console.log("PASS concurrent administrators produce one ledger entry, one wallet credit and one notification");
    });

    // Legacy/inconsistent PAID records must fail closed; never silently replay or re-credit.
    await runCase("paid without ledger", async () => {
      const person = await driver();
      await payroll(person.id, 450, "PAID", null);
      const instance = service(first);
      let calculations = 0;
      instance.calculateMonthlyPayroll = async () => {
        calculations++;
        return [{
          driverId: person.id, totalAmount: 450, activeAds: 1, gpsPoints: 0,
          driverName: "Synthetic Driver", currency: "DOP",
          penaltyApplied: false, penaltyPercentage: 0,
        }];
      };
      await assert.rejects(invoke(instance, person.id), expectConflict);
      assert.equal(calculations, 0, "PAID reconciliation must not recalculate payroll");
      assert.equal(await first.wallet.count({ where: { driverId: person.id } }), 0);
      console.log("PASS PAID payroll without ledger fails closed");
    });
    await runCase("mismatched ledger", async () => {
      const person = await driver();
      const reference = "FIXTURE-MISMATCH-" + randomUUID();
      await payroll(person.id, 450, "PAID", reference);
      await first.financialTransaction.create({ data: {
        type: "OUTGOING", category: "OPEX_DRIVER_PAYOUT", amount: 451,
        netAmount: 451, taxAmount: 0, entityId: person.id, reference,
        status: "COMPLETED",
      } });
      const instance = service(first);
      let calculations = 0;
      instance.calculateMonthlyPayroll = async () => {
        calculations++;
        return [{
          driverId: person.id, totalAmount: 450, activeAds: 1, gpsPoints: 0,
          driverName: "Synthetic Driver", currency: "DOP",
          penaltyApplied: false, penaltyPercentage: 0,
        }];
      };
      await assert.rejects(invoke(instance, person.id), expectConflict);
      assert.equal(calculations, 0, "PAID reconciliation must not recalculate payroll");
      assert.equal(await first.wallet.count({ where: { driverId: person.id } }), 0);
      console.log("PASS PAID payroll with mismatched ledger fails closed");
    });

    // A valid PAID replay is read-only and must not send another notification.
    await runCase("valid paid replay", async () => {
      const person = await driver();
      const reference = "PAY-2611-" + randomUUID().slice(0, 8); // Legacy format must still replay.
      const record = await payroll(person.id, 321, "PAID", reference);
      await first.financialTransaction.create({ data: {
        type: "OUTGOING", category: "OPEX_DRIVER_PAYOUT", amount: 321,
        netAmount: 321, taxAmount: 0, entityId: person.id, reference,
        status: "COMPLETED",
      } });
      await first.wallet.create({ data: { driverId: person.id, availableBalance: 321 } });
      const notificationCount = notifications.length;
      const instance = service(first);
      let calculations = 0;
      instance.calculateMonthlyPayroll = async () => {
        calculations++;
        return [{
          driverId: person.id, totalAmount: 321, activeAds: 1, gpsPoints: 0,
          driverName: "Synthetic Driver", currency: "DOP",
          penaltyApplied: false, penaltyPercentage: 0,
        }];
      };
      const result = await invoke(instance, person.id);
      assert.equal(result.id, record.id);
      assert.equal(result.referenceNum, reference);
      assert.equal(calculations, 0, "PAID replay must not recalculate payroll");
      assert.equal((await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } })).availableBalance, 321);
      assert.equal(notifications.length, notificationCount);
      console.log("PASS valid PAID replay verifies ledger without re-credit or duplicate notification");
    });
    // Abort the real transaction after the wallet write, before commit.
    // Verify rollback from a second independent client and retry the same payroll.
    await runCase("rollback after wallet write", async () => {
      const person = await driver();
      const amount = 543.21;
      const record = await payroll(person.id, amount);
      const notificationsBefore = notifications.length;
      let walletWrites = 0;
      const injected = new Error("F15_FIXTURE_ABORT_AFTER_WALLET");
      const failing = service(first, async () => {}, async () => {
        walletWrites++;
        throw injected;
      });
      await assert.rejects(invoke(failing, person.id), error =>
        error?.message === injected.message);
      assert.equal(walletWrites, 1, "Failure must occur after a real wallet write");
      const rolledBack = await second.payrollPayment.findUniqueOrThrow({
        where: { id: record.id },
      });
      assert.equal(rolledBack.status, "PENDING");
      assert.equal(rolledBack.amount, amount);
      assert.equal(rolledBack.referenceNum, null);
      assert.equal(rolledBack.paidAt, null);
      assert.equal(await second.financialTransaction.count({
        where: { entityId: person.id },
      }), 0);
      assert.equal(await second.wallet.count({ where: { driverId: person.id } }), 0);
      assert.equal(notifications.length, notificationsBefore);

      const recovered = await invoke(service(second), person.id);
      assert.equal(recovered.id, record.id);
      assert.equal(recovered.status, "PAID");
      assert.equal(recovered.amount, amount);
      const ledger = await first.financialTransaction.findMany({
        where: { entityId: person.id },
      });
      assert.equal(ledger.length, 1);
      assert.equal(ledger[0].reference, recovered.referenceNum);
      assert.equal(ledger[0].amount, amount);
      assert.equal((await first.wallet.findUniqueOrThrow({
        where: { driverId: person.id },
      })).availableBalance, amount);
      assert.equal(notifications.length, notificationsBefore + 1);
      console.log("PASS rollback after wallet write preserves payroll and retry credits once");
    });
    await runCase("canonical recorded payroll evidence is read-only", async () => {
      const person = await driver();
      const pending = await payroll(person.id, 123.45);
      const instance = new FinanceService(first, {}, {}, {}, {
        async sendDriverNotification(...args) { notifications.push(args); },
      }, {});
      await assert.rejects(instance.getRecordedPayrollSettlement(randomUUID()),
        error => error?.getStatus?.() === 404);
      await assert.rejects(instance.getRecordedPayrollSettlement(pending.id), expectConflict);
      const paid = await invoke(instance, person.id);
      const ledger = await first.financialTransaction.findUniqueOrThrow({
        where: { reference: paid.referenceNum },
      });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      const notificationCount = notifications.length;
      const evidence = await instance.getRecordedPayrollSettlement(paid.id);
      assert.deepEqual(evidence, {
        payrollId: paid.id, driverId: person.id, month: 11, year: 2026,
        amount: 123.45, currency: "DOP", recordedAt: paid.paidAt.toISOString(),
        reference: paid.referenceNum, ledgerId: ledger.id,
        evidenceType: "RECORDED_PAYROLL_SETTLEMENT",
        bankTransferEvidence: "NOT_ESTABLISHED",
      });
      assert.deepEqual(await instance.getRecordedPayrollSettlement(paid.id), evidence);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } }), paid);
      assert.deepEqual(await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } }), ledger);
      assert.deepEqual(await first.wallet.findUniqueOrThrow({ where: { id: wallet.id } }), wallet);
      assert.equal(notifications.length, notificationCount);
      const duplicate = await first.payrollPayment.create({ data: {
        driverId: person.id, month: 12, year: 2026, status: "PAID",
        amount: paid.amount, referenceNum: paid.referenceNum, paidAt: paid.paidAt,
      } });
      await assert.rejects(instance.getRecordedPayrollSettlement(paid.id), expectConflict);
      await assert.rejects(instance.getRecordedPayrollSettlement(duplicate.id), expectConflict);
      // Remove only the deliberately inserted synthetic duplicate after verifying rejection.
      await first.payrollPayment.delete({ where: { id: duplicate.id } });
      const legacy = await driver();
      const incomplete = await payroll(legacy.id, 123, "PAID", null);
      await assert.rejects(instance.getRecordedPayrollSettlement(incomplete.id), expectConflict);
      const invalid = await driver();
      const invalidRecord = await payroll(invalid.id, 123, "PAID", "FIXTURE-EVIDENCE-" + randomUUID());
      await first.payrollPayment.update({ where: { id: invalidRecord.id }, data: { paidAt: new Date() } });
      await first.wallet.create({ data: { driverId: invalid.id, availableBalance: 123 } });
      await first.financialTransaction.create({ data: {
        type: "OUTGOING", category: "OPEX_DRIVER_PAYOUT", amount: 124,
        netAmount: 124, taxAmount: 0, currency: "DOP", entityId: invalid.id,
        reference: invalidRecord.referenceNum, status: "COMPLETED",
      } });
      await assert.rejects(instance.getRecordedPayrollSettlement(invalidRecord.id), expectConflict);
      assert.equal(notifications.length, notificationCount);
      console.log("TAD_RECORDED_PAYROLL_EVIDENCE_PASS");
    });

    await runCase("durable delivery claim laboratory", async () => {
      const { claimRecordedPayrollDelivery, recordPayrollDeliveryOutcome } =
        require("../src/modules/finance/payroll-delivery-claim.candidate.ts");
      await sql(fs.readFileSync(path.join(api, "scripts/fixtures/payroll-delivery-claim.candidate.sql"), "utf8"));
      const person = await driver();
      await payroll(person.id, 125);
      const paid = await invoke(service(first), person.id);
      const ledger = await first.financialTransaction.findUniqueOrThrow({
        where: { reference: paid.referenceNum },
      });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      const count = notifications.length;
      const input = {
        payrollId: paid.id, ledgerId: ledger.id, channel: "WHATSAPP",
        evidenceDigest: "a".repeat(64), recipientDigest: "b".repeat(64),
      };
      const claims = await Promise.all(Array.from({ length: 10 }, (_, i) =>
        claimRecordedPayrollDelivery(i % 2 ? first : second, input)));
      const winner = claims.filter(row => row.kind === "claimed");
      assert.equal(winner.length, 1);
      assert.equal(claims.filter(row => row.kind === "existing").length, 9);
      assert.ok(claims.filter(row => row.kind === "existing").every(row => !("claimId" in row)));
      const claimId = winner[0].claimId;
      assert.equal(await recordPayrollDeliveryOutcome(second, claimId, "UNKNOWN"), "recorded");
      assert.equal(await recordPayrollDeliveryOutcome(first, claimId, "ACCEPTED"), "not-claimed");
      assert.deepEqual(await claimRecordedPayrollDelivery(first, input), { kind: "existing", state: "UNKNOWN" });
      assert.deepEqual(await claimRecordedPayrollDelivery(second, {
        ...input, recipientDigest: "c".repeat(64),
      }), { kind: "conflict" });
      assert.deepEqual(await claimRecordedPayrollDelivery(second, {
        ...input, evidenceDigest: "d".repeat(64),
      }), { kind: "conflict" });
      const email = await claimRecordedPayrollDelivery(first, { ...input, channel: "EMAIL" });
      assert.equal(email.kind, "claimed");
      assert.equal(await recordPayrollDeliveryOutcome(first, email.claimId, "ACCEPTED"), "recorded");
      assert.deepEqual(await claimRecordedPayrollDelivery(second, {
        ...input, channel: "EMAIL",
      }), { kind: "existing", state: "ACCEPTED" });
      await assert.rejects(claimRecordedPayrollDelivery(first, { ...input, channel: "SMS" }));
      await assert.rejects(claimRecordedPayrollDelivery(first, { ...input, recipientDigest: "raw-phone" }));
      await assert.rejects(recordPayrollDeliveryOutcome(first, claimId, "CLAIMED"));
      assert.equal(await recordPayrollDeliveryOutcome(first, randomUUID(), "UNKNOWN"), "not-claimed");
      assert.equal(await sql('SELECT count(*) FROM "tad_payroll_delivery_claim_lab"'), "2");
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } }), paid);
      assert.deepEqual(await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } }), ledger);
      assert.deepEqual(await first.wallet.findUniqueOrThrow({ where: { id: wallet.id } }), wallet);
      assert.equal(notifications.length, count);
      console.log("TAD_PAYROLL_DELIVERY_CLAIM_LAB_PASS");
    });

    await runCase("append-only provider observation laboratory", async () => {
      const { claimRecordedPayrollDelivery, recordPayrollDeliveryOutcome } =
        require("../src/modules/finance/payroll-delivery-claim.candidate.ts");
      const { appendPayrollDeliveryObservation, summarizePayrollDeliveryObservation } =
        require("../src/modules/finance/payroll-delivery-observation.candidate.ts");
      await sql(fs.readFileSync(path.join(api, "scripts/fixtures/payroll-delivery-observation.candidate.sql"), "utf8"));
      const person = await driver();
      await payroll(person.id, 126);
      const paid = await invoke(service(first), person.id);
      const ledger = await first.financialTransaction.findUniqueOrThrow({
        where: { reference: paid.referenceNum },
      });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      const count = notifications.length;
      const input = {
        payrollId: paid.id, ledgerId: ledger.id, channel: "WHATSAPP",
        evidenceDigest: "1".repeat(64), recipientDigest: "2".repeat(64),
      };
      const claim = await claimRecordedPayrollDelivery(first, input);
      assert.equal(claim.kind, "claimed");
      const id = claim.claimId;
      const observation = {
        claimId: id, providerEventDigest: "3".repeat(64),
        providerMessageDigest: "4".repeat(64), outcome: "DELIVERED",
      };
      assert.equal(await appendPayrollDeliveryObservation(first, observation), "not-terminal");
      assert.equal(await recordPayrollDeliveryOutcome(first, id, "UNKNOWN"), "recorded");
      const outcomes = await Promise.all(Array.from({ length: 10 }, (_, i) =>
        appendPayrollDeliveryObservation(i % 2 ? first : second, observation)));
      assert.equal(outcomes.filter(x => x === "recorded").length, 1);
      assert.equal(outcomes.filter(x => x === "existing").length, 9);
      assert.equal(await appendPayrollDeliveryObservation(first, {
        ...observation, outcome: "FAILED_DEFINITE",
      }), "conflict");
      assert.equal(await appendPayrollDeliveryObservation(first, {
        ...observation, providerEventDigest: "5".repeat(64),
        providerMessageDigest: "6".repeat(64),
      }), "conflict");
      assert.equal(await appendPayrollDeliveryObservation(first, {
        ...observation, providerEventDigest: "7".repeat(64), outcome: "ACCEPTED",
      }), "recorded");
      assert.deepEqual(await summarizePayrollDeliveryObservation(first, id), {
        reservation: "UNKNOWN", observation: "DELIVERED", resendAllowed: false,
      });
      assert.equal(await appendPayrollDeliveryObservation(first, {
        ...observation, providerEventDigest: "8".repeat(64), outcome: "FAILED_DEFINITE",
      }), "recorded");
      assert.deepEqual(await summarizePayrollDeliveryObservation(first, id), {
        reservation: "UNKNOWN", observation: "CONFLICT", resendAllowed: false,
      });
      assert.deepEqual(await claimRecordedPayrollDelivery(second, input), {
        kind: "existing", state: "UNKNOWN",
      });
      assert.equal(await appendPayrollDeliveryObservation(first, {
        ...observation, claimId: randomUUID(),
      }), "not-found");
      await assert.rejects(appendPayrollDeliveryObservation(first, {
        ...observation, providerMessageDigest: "raw-provider-id",
      }));
      const other = await claimRecordedPayrollDelivery(second, { ...input, channel: "EMAIL" });
      assert.equal(other.kind, "claimed");
      assert.equal(await recordPayrollDeliveryOutcome(second, other.claimId, "UNKNOWN"), "recorded");
      assert.equal(await appendPayrollDeliveryObservation(second, {
        ...observation, claimId: other.claimId, providerEventDigest: "9".repeat(64),
      }), "conflict");
      assert.equal(await appendPayrollDeliveryObservation(second, {
        ...observation, claimId: other.claimId, providerMessageDigest: "a".repeat(64),
      }), "conflict");
      assert.deepEqual(await summarizePayrollDeliveryObservation(second, other.claimId), {
        reservation: "UNKNOWN", observation: "NONE", resendAllowed: false,
      });
      assert.equal(await sql('SELECT count(*) FROM "tad_payroll_delivery_message_lab"'), "1");
      assert.equal(await sql('SELECT count(*) FROM "tad_payroll_delivery_observation_lab"'), "3");
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } }), paid);
      assert.deepEqual(await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } }), ledger);
      assert.deepEqual(await first.wallet.findUniqueOrThrow({ where: { id: wallet.id } }), wallet);
      assert.equal(notifications.length, count);
      console.log("TAD_PAYROLL_DELIVERY_OBSERVATION_LAB_PASS");
    });

    await runCase("integrated UltraMsg reconciliation laboratory", async () => {
      const { createHash, createSecretKey, randomBytes } = require("node:crypto");
      const { createPayrollRecipientFingerprint, verifyPayrollRecipientFingerprint } =
        require("../src/modules/finance/payroll-recipient-hmac.candidate.ts");
      const { claimRecordedPayrollDelivery, recordPayrollDeliveryOutcome } =
        require("../src/modules/finance/payroll-delivery-claim.candidate.ts");
      const { appendPayrollDeliveryObservation, summarizePayrollDeliveryObservation } =
        require("../src/modules/finance/payroll-delivery-observation.candidate.ts");
      const { createUltraMsgPayrollReadPort } =
        require("../src/modules/finance/payroll-ultramsg-http-read.candidate.ts");
      const { observeUltraMsgPayrollDelivery } =
        require("../src/modules/finance/payroll-ultramsg-read.candidate.ts");
      const person = await driver();
      await payroll(person.id, 127);
      const instance = service(first);
      const paid = await invoke(instance, person.id);
      const evidence = await instance.getRecordedPayrollSettlement(paid.id);
      const ledger = await first.financialTransaction.findUniqueOrThrow({ where: { id: evidence.ledgerId } });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      const count = notifications.length;
      const phone = "+18095550100"; // Synthetic recipient; not fetched from an auth provider.
      const context = { payrollId: paid.id, driverId: person.id, phone };
      const historicalKey = createSecretKey(randomBytes(32));
      const keys = new Map([["fixture-v1", historicalKey], ["fixture-v2", createSecretKey(randomBytes(32))]]);
      const fingerprint = createPayrollRecipientFingerprint(keys, "fixture-v1", context);
      const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
      const input = {
        payrollId: paid.id, ledgerId: ledger.id, channel: "WHATSAPP",
        evidenceDigest: hash("fixture-evidence-v1", evidence),
        recipientDigest: fingerprint.digest,
        recipientKeyId: fingerprint.keyId,
      };
      const claim = await claimRecordedPayrollDelivery(first, input);
      assert.equal(claim.kind, "claimed");
      const id = claim.claimId;
      const binding = { instanceId: "instance123", messageId: 311777, referenceId: id, phone };
      const messageDigest = hash("fixture-message-v1", binding.instanceId, binding.messageId);
      assert.equal(await recordPayrollDeliveryOutcome(first, id, "UNKNOWN"), "recorded");
      const row = {
        id: binding.messageId, referenceId: binding.referenceId, to: "18095550100@c.us",
        type: "chat", status: "sent", ack: "server", body: "synthetic private content",
      };
      let responseRows = [row];
      let readCount = 0;
      let unavailable = false;
      let mutateDuringRead = false;
      const port = createUltraMsgPayrollReadPort(
        { instanceId: binding.instanceId, token: "synthetic-fixture-token" },
        async (url, init) => {
          readCount++;
          assert.equal(init.method, "GET");
          assert.equal(init.redirect, "error");
          assert.equal(new URL(url).origin, "https://api.ultramsg.com");
          if (unavailable) throw new Error("synthetic transport failure");
          if (mutateDuringRead) {
            await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount + 1 } });
          }
          return new Response(JSON.stringify({ messages: responseRows }), {
            headers: { "content-type": "application/json" },
          });
        },
      );
      const { reconcileBoundUltraMsgObservationLab } =
        require("../src/modules/finance/payroll-ultramsg-reconciliation.candidate.ts");
      const run = (client = first, change = {}, keyRing = keys) =>
        reconcileBoundUltraMsgObservationLab(client, port, keyRing, {
          claimId: id, binding, context, ...change,
        });
      assert.equal(await run(), "conflict", "Missing dispatch binding must not be inferred");
      assert.equal(readCount, 0);
      assert.equal(await appendPayrollDeliveryObservation(first, {
        claimId: id, providerMessageDigest: messageDigest,
        providerEventDigest: hash("unbound-fixture-event", id), outcome: "DELIVERED",
      }, true), "conflict");
      // Simulate a previously established dispatch receipt. No provider call or
      // actual dispatch is made; polling must not establish a new message identity.
      await first.$executeRaw`
        INSERT INTO "tad_payroll_delivery_message_lab" ("claim_id", "provider_message_digest")
        VALUES (${id}::uuid, ${messageDigest})
      `;
      assert.equal(verifyPayrollRecipientFingerprint(keys, fingerprint, context), "matched");
      const retiredKeys = new Map([["fixture-v2", keys.get("fixture-v2")]]);
      assert.equal(await run(first, {}, retiredKeys), "unavailable");
      assert.equal(await run(first, { context: { ...context, phone: "+18295550100" } }), "conflict");
      assert.equal(await run(first, { binding: { ...binding, messageId: 311778 } }), "conflict");
      assert.equal(await run(first, { binding: { ...binding, referenceId: randomUUID() } }), "conflict");
      assert.equal(readCount, 0, "Unbound identities must not reach the provider read port");
      assert.equal(await run(first, { keyId: "fixture-v2" }), "conflict", "Caller cannot choose historical key");
      assert.equal(readCount, 0);
      assert.deepEqual(await claimRecordedPayrollDelivery(second, { ...input, recipientKeyId: "fixture-v2" }), { kind: "conflict" });
      await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount + 1 } });
      try {
        assert.equal(await run(), "conflict", "Invalid ledger must block polling");
        assert.equal(readCount, 0);
      } finally {
        await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount } });
      }
      await second.payrollPayment.update({ where: { id: paid.id }, data: { amount: paid.amount + 1 } });
      await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount + 1, netAmount: ledger.netAmount + 1 } });
      try {
        assert.equal(await run(), "conflict", "Coherent but changed evidence must block polling");
        assert.equal(readCount, 0);
      } finally {
        await second.payrollPayment.update({ where: { id: paid.id }, data: { amount: paid.amount } });
        await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount, netAmount: ledger.netAmount } });
      }
      mutateDuringRead = true;
      try {
        assert.equal(await run(), "conflict", "Changed evidence during network must block append");
      } finally {
        mutateDuringRead = false;
        await second.financialTransaction.update({ where: { id: ledger.id }, data: { amount: ledger.amount } });
      }
      assert.deepEqual(await summarizePayrollDeliveryObservation(first, id), {
        reservation: "UNKNOWN", observation: "NONE", resendAllowed: false,
      });
      responseRows = [];
      assert.equal(await run(), "unknown");
      responseRows = [row, { ...row, id: 311778 }];
      assert.equal(await run(), "unknown");
      unavailable = true;
      assert.equal(await run(), "unavailable");
      unavailable = false;
      assert.deepEqual(await summarizePayrollDeliveryObservation(first, id), {
        reservation: "UNKNOWN", observation: "NONE", resendAllowed: false,
      });
      const restoredPayroll = await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } });
      const restoredLedger = await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } });
      assert.deepEqual({ ...restoredPayroll, ...("updatedAt" in paid ? { updatedAt: paid.updatedAt } : {}) }, paid);
      assert.deepEqual({ ...restoredLedger, ...("updatedAt" in ledger ? { updatedAt: ledger.updatedAt } : {}) }, ledger);
      responseRows = [row];
      // Test at the actual append boundary, after the eligibility callback.
      // NOWAIT proves conflicting locks without sleeps or timing guesses.
      let lockChecks = 0;
      const lockConflict = error =>
        error?.code === "P2010" && error?.meta?.code === "55P03";
      const lockedClient = new Proxy(first, {
        get(target, property) {
          if (property !== "$transaction") {
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return (callback, ...args) => target.$transaction(tx =>
            callback(new Proxy(tx, {
              get(transaction, method) {
                const value = Reflect.get(transaction, method, transaction);
                if (method !== "$executeRaw") {
                  return typeof value === "function" ? value.bind(transaction) : value;
                }
                return async (strings, ...params) => {
                  if (strings.join(" ").includes('INSERT INTO "tad_payroll_delivery_observation_lab"')) {
                    await assert.rejects(second.$queryRaw`
                      SELECT "id" FROM "payroll_payments"
                      WHERE "id" = ${paid.id}::uuid FOR NO KEY UPDATE NOWAIT
                    `, lockConflict);
                    await assert.rejects(second.$queryRaw`
                      SELECT "id" FROM "financial_transactions"
                      WHERE "id" = ${ledger.id}::uuid FOR NO KEY UPDATE NOWAIT
                    `, lockConflict);
                    await assert.rejects(second.$queryRaw`
                      SELECT "claim_id" FROM "tad_payroll_delivery_message_lab"
                      WHERE "claim_id" = ${id}::uuid FOR NO KEY UPDATE NOWAIT
                    `, lockConflict);
                    await assert.rejects(second.$queryRaw`
                      SELECT "id" FROM "wallets"
                      WHERE "id" = ${wallet.id}::uuid FOR UPDATE NOWAIT
                    `, lockConflict);
                    // Only wallet existence matters; balance writers must not
                    // be blocked by a stronger wallet row lock than necessary.
                    assert.equal((await second.$queryRaw`
                      SELECT "id" FROM "wallets"
                      WHERE "id" = ${wallet.id}::uuid FOR NO KEY UPDATE NOWAIT
                    `).length, 1);
                    lockChecks++;
                  }
                  return value.call(transaction, strings, ...params);
                };
              },
            })), ...args);
        },
      });
      assert.equal(await run(lockedClient), "recorded");
      assert.equal(lockChecks, 1);
      // Transaction ended: locks must be released, not retained during polling.
      assert.equal((await second.$queryRaw`
        SELECT "id" FROM "payroll_payments"
        WHERE "id" = ${paid.id}::uuid FOR UPDATE NOWAIT
      `).length, 1);
      assert.equal((await second.$queryRaw`
        SELECT "id" FROM "financial_transactions"
        WHERE "id" = ${ledger.id}::uuid FOR UPDATE NOWAIT
      `).length, 1);
      console.log("TAD_PAYROLL_OBSERVATION_ROW_LOCKS_LAB_PASS");
      responseRows = [{ ...row, ack: "device" }];
      const observed = await Promise.all(Array.from({ length: 10 }, (_, i) => run(i % 2 ? first : second)));
      assert.equal(observed.filter(x => x === "recorded").length, 1);
      assert.equal(observed.filter(x => x === "existing").length, 9);
      responseRows = [{ ...row, ack: "read" }];
      assert.equal(await run(), "existing");
      const events = await first.$queryRaw`SELECT count(*)::int AS count FROM "tad_payroll_delivery_observation_lab" WHERE "claim_id" = ${id}::uuid`;
      assert.deepEqual(events, [{ count: 2 }]);
      assert.deepEqual(await summarizePayrollDeliveryObservation(first, id), {
        reservation: "UNKNOWN", observation: "DELIVERED", resendAllowed: false,
      });
      assert.deepEqual(await claimRecordedPayrollDelivery(second, input), { kind: "existing", state: "UNKNOWN" });
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } }), restoredPayroll);
      assert.deepEqual(await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } }), restoredLedger);
      assert.deepEqual(await first.wallet.findUniqueOrThrow({ where: { id: wallet.id } }), wallet);
      assert.equal(notifications.length, count);
      console.log("TAD_ULTRAMSG_RECONCILIATION_E2E_LAB_PASS");
    });

    await runCase("payroll reference uniqueness migration laboratory", async () => {
      const readFixture = name => fs.readFileSync(path.join(api, "scripts/fixtures", name), "utf8");
      const preflightSql = readFixture("payroll-reference-preflight.sql");
      const indexSql = readFixture("payroll-reference-unique.candidate.sql");
      const preflight = async () => JSON.parse(await sql(preflightSql));
      const original = await preflight();
      assert.equal(original.duplicate_groups, 0);
      const person = await driver();
      const other = await driver();
      const third = await driver();
      await payroll(person.id, 128);
      const paid = await invoke(service(first), person.id);
      const ledger = await first.financialTransaction.findUniqueOrThrow({ where: { reference: paid.referenceNum } });
      const wallet = await first.wallet.findUniqueOrThrow({ where: { driverId: person.id } });
      const count = notifications.length;
      const duplicate = await payroll(other.id, 128, "PAID", paid.referenceNum);
      const blank = await payroll(third.id, 10, "PENDING", "   ");
      const dirty = await preflight();
      assert.equal(dirty.duplicate_groups, 1);
      assert.equal(dirty.duplicate_rows, 2);
      assert.equal(dirty.blank_references, original.blank_references + 1);
      assert.equal(dirty.total_rows, original.total_rows + 3);
      assert.ok(!JSON.stringify(dirty).includes(paid.referenceNum));
      await assert.rejects(sql(indexSql), error =>
        /could not create unique index|duplicate key/i.test(error.stderr || error.message));
      assert.deepEqual(await preflight(), dirty);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: duplicate.id } }), duplicate);
      assert.equal(await sql("SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'tad_payroll_reference_unique_lab'"), "0");
      await assert.rejects(service(first).getRecordedPayrollSettlement(paid.id), expectConflict);

      // The earlier atomic build failed cleanly. A concurrent build behaves
      // differently: it can leave an invalid index in the catalog.
      const concurrentIndex = 'CREATE UNIQUE INDEX CONCURRENTLY "tad_payroll_reference_concurrent_lab" ON "public"."payroll_payments" ("reference_num")';
      const concurrentState = async () => JSON.parse(await sql(`
        SELECT COALESCE(json_agg(json_build_object(
          'valid', i.indisvalid, 'ready', i.indisready, 'live', i.indislive,
          'unique', i.indisunique, 'definition', pg_get_indexdef(i.indexrelid)
        )), '[]'::json)
        FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'tad_payroll_reference_concurrent_lab'
          AND i.indrelid = 'public.payroll_payments'::regclass
      `));
      const isolatedStatement = async statement => {
        assert.equal(await sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text"), db + ":true");
        return sql(statement); // fixed statement, disposable container, own psql session
      };
      await assert.rejects(isolatedStatement("BEGIN; " + concurrentIndex + "; COMMIT;"),
        error => /cannot run inside a transaction block/i.test(error.stderr || error.message));
      assert.deepEqual(await concurrentState(), []);
      await assert.rejects(isolatedStatement(concurrentIndex),
        error => /could not create unique index|duplicate key/i.test(error.stderr || error.message));
      const invalid = await concurrentState();
      assert.equal(invalid.length, 1);
      assert.equal(invalid[0].valid, false);
      assert.equal(invalid[0].unique, true);
      assert.deepEqual(await preflight(), dirty);
      // IF NOT EXISTS is not a recovery mechanism: it can succeed without
      // rebuilding the invalid index. Demonstrate this only in the fixture.
      await isolatedStatement(concurrentIndex.replace("INDEX CONCURRENTLY", "INDEX CONCURRENTLY IF NOT EXISTS"));
      assert.deepEqual(await concurrentState(), invalid);
      // Drop only the exact invalid synthetic index, never a valid index.
      assert.equal((await concurrentState())[0].valid, false);
      await isolatedStatement('DROP INDEX CONCURRENTLY "public"."tad_payroll_reference_concurrent_lab"');
      assert.deepEqual(await concurrentState(), []);
      assert.deepEqual(await preflight(), dirty);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: duplicate.id } }), duplicate);

      // Test cleanup only: never propose deleting historical production data.
      await first.payrollPayment.delete({ where: { id: duplicate.id } });
      await first.payrollPayment.delete({ where: { id: blank.id } });
      assert.equal((await preflight()).duplicate_groups, 0);
      assert.equal((await preflight()).blank_references, original.blank_references);
      await sql(indexSql);
      assert.equal(await sql("SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'tad_payroll_reference_unique_lab' AND i.indisunique AND i.indisvalid"), "1");
      await isolatedStatement(concurrentIndex);
      const valid = await concurrentState();
      assert.equal(valid.length, 1);
      assert.equal(valid[0].valid, true);
      assert.equal(valid[0].ready, true);
      assert.equal(valid[0].live, true);
      assert.equal(valid[0].unique, true);
      assert.match(valid[0].definition, /ON public\.payroll_payments USING btree \(reference_num\)$/);
      // Remove the ordinary synthetic index only after proving its replacement
      // is valid. All remaining uniqueness/rollback assertions exercise CIC.
      await isolatedStatement('DROP INDEX "public"."tad_payroll_reference_unique_lab"');
      assert.equal(await sql("SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'tad_payroll_reference_unique_lab'"), "0");
      const pendingA = await payroll(other.id, 22);
      const pendingB = await payroll(third.id, 23);
      assert.equal(pendingA.referenceNum, null);
      assert.equal(pendingB.referenceNum, null);
      const newReference = "FIXTURE-CONCURRENT-" + randomUUID();
      const contenders = await Promise.allSettled([
        first.payrollPayment.update({ where: { id: pendingA.id }, data: { referenceNum: newReference } }),
        second.payrollPayment.update({ where: { id: pendingB.id }, data: { referenceNum: newReference } }),
      ]);
      assert.equal(contenders.filter(x => x.status === "fulfilled").length, 1);
      const rejected = contenders.find(x => x.status === "rejected");
      assert.equal(rejected.reason.code, "P2002");
      const remaining = await first.payrollPayment.findMany({ where: { id: { in: [pendingA.id, pendingB.id] } } });
      assert.equal(remaining.filter(x => x.referenceNum === newReference).length, 1);
      const loser = remaining.find(x => x.referenceNum === null);
      assert.ok(loser);
      await assert.rejects(second.$transaction(async tx => {
        await tx.wallet.update({ where: { id: wallet.id }, data: { availableBalance: { increment: 1 } } });
        await tx.payrollPayment.update({ where: { id: loser.id }, data: { referenceNum: paid.referenceNum } });
      }), error => error.code === "P2002");
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: loser.id } }), loser);
      const insertionDriver = await driver();
      await assert.rejects(payroll(insertionDriver.id, 30, "PENDING", paid.referenceNum), error => error.code === "P2002");
      assert.equal((await preflight()).duplicate_groups, 0);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({ where: { id: paid.id } }), paid);
      assert.deepEqual(await first.financialTransaction.findUniqueOrThrow({ where: { id: ledger.id } }), ledger);
      assert.deepEqual(await first.wallet.findUniqueOrThrow({ where: { id: wallet.id } }), wallet);
      assert.equal(notifications.length, count);
      assert.equal((await service(first).getRecordedPayrollSettlement(paid.id)).reference, paid.referenceNum);
      console.log("TAD_PAYROLL_REFERENCE_CONCURRENT_INDEX_RECOVERY_LAB_PASS");
      console.log("TAD_PAYROLL_REFERENCE_UNIQUENESS_LAB_PASS");
    });

    await runCase("payroll reference index 10x benchmark laboratory", async () => {
      const { measurePayrollReferenceIndexes } = require("./payroll-reference-index-benchmark.cjs");
      const metrics = await measurePayrollReferenceIndexes(sql);
      assert.deepEqual(metrics.map(item => item.rows), [10000, 100000]);
      for (const item of metrics) {
        assert.equal(item.builds.length, 4);
        assert.equal(item.lookups.unindexed.samples.length, 5);
        assert.equal(item.lookups.indexed.samples.length, 5);
        assert.ok(item.lookups.indexed.nodes.some(node => node.includes("Index")));
      }
      console.log("TAD_PAYROLL_REFERENCE_INDEX_10X_METRICS " + JSON.stringify(metrics));
      console.log("TAD_PAYROLL_REFERENCE_INDEX_10X_LAB_PASS");
    });

    if (failures.length) {
      throw new Error("RED payroll contracts: " + failures.length + "\n" + failures.join("\n"));
    }
    console.log("TAD_FINANCE_PAYROLL_PRISMA_PASS");
  } finally {
    stage("cleanup-disconnect-start");
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    stage("cleanup-disconnect-settled");
    try {
      await docker(["stop", "--time", "10", container], 20000);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm", "-f", container]);
        throw error;
      }
    }
    stage("cleanup-container-stopped");
    fs.rmdirSync(socket);
    fs.rmdirSync(directory);
    stage("cleanup-directory-removed");
    for (const result of disconnected) if (result.status === "rejected") throw result.reason;
  }
}

if (process.platform !== "linux" || process.argv.length !== 3 ||
    process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_FINANCE_PAYROLL_PRISMA_FAIL:", error.message);
    process.exitCode = 1;
  });
}
