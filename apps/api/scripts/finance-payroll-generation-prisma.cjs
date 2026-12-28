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
const db = "tad_fin003_generation_fixture";
const container = "tad-fin003-generation-" + randomUUID();

function stage(name) {
  // Synchronous output survives native termination. No credentials or URLs.
  fs.writeSync(1, "TAD_FIN003_STAGE " + name + "\n");
}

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

// OPS-002: record the actual failing process, not a separate preflight.
// Never log raw process maps, addresses, environment contents or DB URLs.
function nativeProvenance() {
  try {
    const root = path.resolve(api, "../..");
    const boundedPath = value => {
      const relative = path.relative(root, value);
      const safe = relative === ".." || relative.startsWith(".." + path.sep) ||
        path.isAbsolute(relative) ? path.basename(value) : relative;
      return safe.replace(/[^A-Za-z0-9_.@/+~-]/g, "_").slice(0, 350);
    };
    const file = value => {
      const real = fs.realpathSync(value);
      const stat = fs.statSync(real);
      return { entry: boundedPath(value), real: boundedPath(real),
        size: stat.size, inode: stat.ino, device: stat.dev };
    };
    const entry = require.resolve("@prisma/client");
    const generated = require("node:module").createRequire(entry);
    const generatedPath = generated.resolve(".prisma/client/default");
    const runtime = Object.keys(require.cache)
      .filter(name => /\/@prisma\/client\/runtime\/(library|binary)\.js$/.test(name))
      .map(file);
    // Read only file-backed mappings for selected native libraries, never
    // print addresses or contents. This is a snapshot before first connect.
    const paths = new Set();
    for (const line of fs.readFileSync("/proc/self/maps", "utf8").split("\n")) {
      const match = line.match(/^[0-9a-f]+-[0-9a-f]+\s+\S+\s+\S+\s+\S+\s+\d+\s+(\/[^\n]+)$/);
      if (!match) continue;
      const value = match[1];
      if (/(?:libquery_engine[^/]*\.so\.node|lib(?:ssl|crypto|node|c|gcc_s|stdc\+\+)\.so(?:\.[0-9]+)*)$/.test(path.basename(value))) {
        paths.add(value);
      }
    }
    const native = [...paths].sort().slice(0, 24).map(value => {
      try { return file(value); }
      catch (error) { return { entry: boundedPath(value), code: error.code || "STAT_FAILED" }; }
    });
    const flag = name => new RegExp("(?:^|\\s)--" + name + "(?:\\s|=|$)").test(process.env.NODE_OPTIONS || "") ||
      process.execArgv.some(arg => arg === "--" + name || arg.startsWith("--" + name + "="));
    const image = value => typeof value === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(value) ? value : "unknown";
    fs.writeSync(1, "TAD_FIN003_NATIVE_PROVENANCE " + JSON.stringify({
      client: file(entry), generated: file(generatedPath), runtime, native,
      node: file(process.execPath), runnerOS: image(process.env.ImageOS),
      runnerImage: image(process.env.ImageVersion),
      preserveSymlinks: flag("preserve-symlinks"), preserveMain: flag("preserve-symlinks-main"),
      engineOverridePresent: Boolean(process.env.PRISMA_QUERY_ENGINE_LIBRARY || process.env.PRISMA_QUERY_ENGINE_BINARY),
      loaderOverridePresent: Boolean(process.env.LD_PRELOAD || process.env.LD_LIBRARY_PATH),
    }) + "\n");
  } catch (error) {
    // Diagnostics must not replace or suppress the real financial contract.
    const code = typeof error.code === "string" && /^[A-Z0-9_]+$/.test(error.code)
      ? error.code : "UNAVAILABLE";
    fs.writeSync(1, "TAD_FIN003_NATIVE_PROVENANCE_UNAVAILABLE " + code + "\n");
  }
}

async function verify() {
  stage("fixture-start");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-finance-payroll-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  const clients = [];
  try {
    stage("docker-start");
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", container,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    stage("docker-started");
    await waitReady();
    stage("postgres-ready");

    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    stage("prisma-import-start");
    const { PrismaClient, Prisma } = require("@prisma/client");
    stage("prisma-import-complete");
    fs.writeSync(1, "TAD_FIN003_RUNTIME " + JSON.stringify({
      node: process.version, arch: process.arch, openssl: process.versions.openssl,
      napi: process.versions.napi, prisma: Prisma.prismaVersion,
    }) + "\n");
    stage("client-construction-start");
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    const [first, second] = clients;
    nativeProvenance();
    stage("first-client-connect-start");
    await first.$connect();
    stage("first-client-connected");
    stage("identity-query-start");
    const identity = await first.$queryRawUnsafe(
      "SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    assert.deepEqual(identity, [{ db, socket: true }], "Refusing non-fixture or TCP connection");

    stage("identity-query-verified");
    const prismaCli = require.resolve("prisma/build/index.js");
    stage("schema-diff-start");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff",
      "--from-empty", "--to-schema-datamodel", schema, "--script"],
    { cwd: api, env: { ...process.env, DATABASE_URL: url.href }, timeout: 60000,
      maxBuffer: 4 * 1024 * 1024 });
    stage("schema-diff-complete");
    await sql(selectFixtureDDL(diff.stdout));
    stage("fixture-ddl-complete");

    stage("service-import-start");
    require("reflect-metadata");
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    const { FinanceService } = require("../src/modules/finance/finance.service.ts");
    stage("service-import-complete");
    // Exercise the real bulk generation method with synthetic calculation results.
    // The production calculation dependencies are deliberately not in this fixture.
    const failures = [];
    let sequence = 1000000;
    async function driver() {
      return first.driver.create({ data: {
        fullName: "Synthetic Generation Driver",
        phone: "809" + String(sequence++),
      } });
    }
    function entry(driverId, amount, status = "PENDING") {
      return {
        driverId, totalAmount: amount, activeAds: 2, gpsPoints: 10,
        penaltyApplied: false, penaltyPercentage: 0, status,
        ...(status === "ERROR" ? { error: true } : {}),
      };
    }
    function service(client, entries, beforeCalculation = async () => {}) {
      const instance = new FinanceService(client, {}, {}, {}, {}, {});
      instance.calculateMonthlyPayroll = async () => {
        await beforeCalculation();
        return entries;
      };
      return instance;
    }
    async function rows(month) {
      return second.payrollPayment.findMany({
        where: { month, year: 2026 }, orderBy: { driverId: "asc" },
      });
    }
    async function runCase(label, operation) {
      stage("case-start " + label);
      try {
        await operation();
        stage("case-complete " + label);
        console.log("PASS " + label);
      } catch (error) {
        failures.push(label + ": " + error.message);
        console.error("FAIL " + label + ": " + error.message);
      }
    }

    await runCase("resume existing period without replacing authorized amounts", async () => {
      const [a, b, c] = await Promise.all([driver(), driver(), driver()]);
      const pending = await first.payrollPayment.create({ data: {
        driverId: a.id, month: 7, year: 2026, amount: 120, status: "PENDING",
      } });
      const paid = await first.payrollPayment.create({ data: {
        driverId: b.id, month: 7, year: 2026, amount: 180,
        status: "PAID", referenceNum: "FIXTURE-LEGACY", paidAt: new Date(),
      } });
      const instance = service(first, [entry(a.id, 999), entry(b.id, 999), entry(c.id, 300)]);
      const result = await instance.triggerMonthlyBilling(7, 2026);
      assert.equal(result.success, true);
      assert.equal(result.count, 1);
      const after = await rows(7);
      assert.equal(after.length, 3);
      assert.deepEqual(after.find(row => row.id === pending.id), pending);
      assert.deepEqual(after.find(row => row.id === paid.id), paid);
      assert.equal(after.find(row => row.driverId === c.id).amount, 300);
      const replay = await instance.triggerMonthlyBilling(7, 2026);
      assert.equal(replay.success, true);
      assert.equal(replay.count, 0);
      assert.deepEqual(await rows(7), after);
    });

    await runCase("database failure then retry completes the entire period", async () => {
      const [a, b] = await Promise.all([driver(), driver()]);
      const entries = [entry(a.id, 111.25), entry(b.id, 987.65)];
      await sql(`CREATE FUNCTION public.fin003_fixture_reject() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.month = 8 AND NEW.amount = 987.65 THEN
            RAISE EXCEPTION 'FIN003_FIXTURE_INSERT_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER fin003_fixture_reject BEFORE INSERT ON public.payroll_payments
        FOR EACH ROW EXECUTE FUNCTION public.fin003_fixture_reject();`);
      try {
        const outcome = await Promise.allSettled([
          service(first, entries).triggerMonthlyBilling(8, 2026),
        ]);
        assert.ok(outcome[0].status === "rejected" || outcome[0].value.success === false,
          "A failed database write must not report success");
      } finally {
        await sql("DROP TRIGGER fin003_fixture_reject ON public.payroll_payments; DROP FUNCTION public.fin003_fixture_reject();");
      }
      const before = await rows(8);
      console.log("FIN003_FIXTURE_ROWS_AFTER_FAILURE=" + before.length);
      const result = await service(second, entries).triggerMonthlyBilling(8, 2026);
      assert.equal(result.success, true);
      const after = await rows(8);
      assert.equal(after.length, 2);
      for (const prior of before) {
        assert.deepEqual(after.find(row => row.id === prior.id), prior);
      }
      assert.equal(after.find(row => row.driverId === b.id).amount, 987.65);
      assert.equal(after.find(row => row.driverId === a.id).amount, 111.25);
    });

    await runCase("concurrent generation creates one immutable record per driver", async () => {
      const [a, b] = await Promise.all([driver(), driver()]);
      const entries = [entry(a.id, 210), entry(b.id, 420)];
      let arrivals = 0;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const wait = async () => { if (++arrivals === 2) release(); await gate; };
      const results = await Promise.allSettled([
        service(first, entries, wait).triggerMonthlyBilling(9, 2026),
        service(second, entries, wait).triggerMonthlyBilling(9, 2026),
      ]);
      assert.equal(results.filter(r => r.status === "fulfilled" && r.value.success).length, 2);
      assert.equal(results.reduce((n, r) => n + r.value.count, 0), 2);
      const after = await rows(9);
      assert.equal(after.length, 2);
      assert.equal(after.find(row => row.driverId === a.id).amount, 210);
      assert.equal(after.find(row => row.driverId === b.id).amount, 420);
    });

    await runCase("calculation errors are not silently reported as successful zero payroll", async () => {
      const [a, b] = await Promise.all([driver(), driver()]);
      const outcome = await Promise.allSettled([
        service(first, [entry(a.id, 0, "ERROR"), entry(b.id, 0)]).triggerMonthlyBilling(10, 2026),
      ]);
      assert.ok(outcome[0].status === "rejected" || outcome[0].value.success === false,
        "A calculation error is not the same as a legitimately zero payroll");
      assert.equal((await rows(10)).length, 0);
    });

    assert.equal(await first.financialTransaction.count(), 0);
    assert.equal(await first.wallet.count(), 0);
    if (failures.length) throw new Error("FIN003 RED contracts: " + failures.length + " " + failures.join(" | "));
    console.log("TAD_FIN003_GENERATION_PASS");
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
    console.error("TAD_FIN003_GENERATION_FAIL:", error.message);
    process.exitCode = 1;
  });
}
