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
  const tables = ["drivers", "payroll_payments", "financial_transactions", "wallets",
    "devices", "campaigns", "device_campaigns", "media", "driver_locations", "playback_events", "advertisers", "videos", "media_assets", "subscriptions", "reconciliation_reports", "_CampaignToDriver"];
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
    // Existing generation recovery cases stub calculation. The mixed-evidence
    // case below exercises both the real calculation and the generation path.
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

    await runCase("mixed real and simulated evidence cannot inflate or generate payroll", async () => {
      const { PayrollAuditService } = require("../src/modules/drivers/payroll-audit.service.ts");
      const instance = new FinanceService(first, {}, {}, {}, {}, new PayrollAuditService(first));
      const month = 11;
      const year = 2026;
      const createDriver = (isSimulated) => first.driver.create({ data: {
        fullName: "Synthetic Test Identity",
        phone: "809" + String(sequence++),
        subscriptionPaid: true,
        isSimulated,
      } });
      const real = await createDriver(false);
      const simulated = await createDriver(true);
      const paidDriver = await createDriver(false);
      const device = (owner, isSimulated) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId: owner.id, isSimulated,
      } });
      const realDevice = await device(real, false);
      const simulatedDevice = await device(real, true);
      const deviceOfSimulated = await device(simulated, false);
      const startDate = new Date(year, month - 1, 1);
      const endDate = new Date(year, month, 0, 23, 59, 59);
      async function media() {
        const campaign = await first.campaign.create({ data: {
          name: "Synthetic Campaign", advertiser: "Fixture", status: "ACTIVE",
          startDate, endDate,
        } });
        return first.media.create({ data: { campaign_id: campaign.id } });
      }
      const eligible = await media();
      const syntheticEvent = await media();
      const syntheticScreen = await media();
      const syntheticOwner = await media();
      const unverified = await media();
      const otherEvent = await media();
      const outside = await media();
      let offset = 0;
      const timestamp = () => new Date(year, month - 1, 15, 12, 0, offset++);
      const play = (screen, asset, options = {}) => ({
        deviceId: screen.deviceId, videoId: asset.id, eventType: "play_confirm",
        verified: true, isSimulated: false, timestamp: timestamp(), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(realDevice, eligible), play(realDevice, eligible),
        play(realDevice, syntheticEvent, { isSimulated: true }),
        play(simulatedDevice, syntheticScreen),
        play(deviceOfSimulated, syntheticOwner),
        play(realDevice, unverified, { verified: false }),
        play(realDevice, otherEvent, { eventType: "END" }),
        play(realDevice, outside, { timestamp: new Date(year, month, 1, 12) }),
      ] });
      const gps = (owner, screen, isSimulated = false) => ({
        driverId: owner.id, deviceId: screen.id, latitude: 19.45,
        longitude: -70.69, timestamp: timestamp(), isSimulated,
      });
      await first.driverLocation.createMany({ data: [
        gps(real, realDevice),
        gps(real, realDevice, true),
        gps(real, simulatedDevice),
        gps(simulated, deviceOfSimulated),
      ] });
      const priorPaid = await first.payrollPayment.create({ data: {
        driverId: paidDriver.id, month, year, amount: 123.45,
        status: "PAID", activeAds: 3, gpsPoints: 17,
        referenceNum: "FIXTURE-MIXED-PAID", paidAt: new Date(),
      } });
      const priorSimulated = await first.payrollPayment.create({ data: {
        driverId: simulated.id, month, year, amount: 999,
        status: "PENDING",
      } });
      const before = await Promise.all([
        first.driver.count(), first.device.count(), first.driverLocation.count(),
        first.playbackEvent.count(), first.payrollPayment.count(),
      ]);
      const calculated = await instance.calculateMonthlyPayroll(month, year);
      assert.ok(calculated.every(row => row.status !== "ERROR"));
      assert.ok(!calculated.some(row => row.driverId === simulated.id));
      const realRow = calculated.find(row => row.driverId === real.id);
      assert.ok(realRow, "Eligible real driver missing");
      assert.equal(realRow.activeAds, 1);
      assert.equal(realRow.gpsPoints, 1);
      assert.equal(realRow.totalAmount, instance.PAY_PER_AD);
      const paidRow = calculated.find(row => row.driverId === paidDriver.id);
      assert.ok(paidRow, "Paid history missing");
      assert.equal(paidRow.status, "PAID");
      assert.equal(paidRow.payrollId, priorPaid.id);
      assert.equal(realRow.payrollId, null);
      assert.equal(paidRow.totalAmount, priorPaid.amount);
      assert.equal(paidRow.activeAds, priorPaid.activeAds);
      assert.equal(paidRow.gpsPoints, priorPaid.gpsPoints);
      assert.deepEqual(await Promise.all([
        first.driver.count(), first.device.count(), first.driverLocation.count(),
        first.playbackEvent.count(), first.payrollPayment.count(),
      ]), before, "Calculation must not mutate source data");
      assert.equal((await instance.triggerMonthlyBilling(month, year)).count, 1);
      const generated = await rows(month);
      assert.equal(generated.length, 3);
      assert.deepEqual(generated.find(row => row.id === priorPaid.id), priorPaid);
      assert.deepEqual(generated.find(row => row.id === priorSimulated.id), priorSimulated);
      assert.equal(generated.find(row => row.driverId === real.id).amount, realRow.totalAmount);
      assert.equal((await instance.triggerMonthlyBilling(month, year)).count, 0);
      assert.deepEqual(await rows(month), generated);
      assert.deepEqual(await Promise.all([
        first.driver.count(), first.device.count(), first.driverLocation.count(),
        first.playbackEvent.count(),
      ]), before.slice(0, 4));
      console.log("TAD_PAYROLL_MIXED_EVIDENCE_PASS");
    });

    await runCase("silent device detection uses hardware IDs and preserves UUIDs", async () => {
      const { VerifiedMetricsService } = require("../src/modules/verified-metrics/verified-metrics.service.ts");
      const instance = new VerifiedMetricsService(first);
      const from = new Date("2024-02-01T00:00:00Z");
      const to = new Date("2024-02-29T23:59:59Z");
      const createDriver = () => first.driver.create({ data: {
        fullName: "Synthetic Anomaly Driver", phone: "809" + String(sequence++),
      } });
      const activeDriver = await createDriver();
      const silentDriver = await createDriver();
      const device = (driverId, taxiNumber) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId, taxiNumber,
      } });
      const active = await device(activeDriver.id, "ANOMALY-A");
      const silent = await device(silentDriver.id, "ANOMALY-B");
      const unrelated = await device(null, "ANOMALY-C");
      const createCampaign = () => first.campaign.create({ data: {
        name: "Synthetic Anomaly Campaign", advertiser: "Fixture", status: "ACTIVE",
        startDate: from, endDate: to,
      } });
      const campaign = await createCampaign();
      const secondCampaign = await createCampaign();
      const asset = await first.mediaAsset.create({ data: {
        campaignId: campaign.id, type: "video/mp4", filename: "fixture.mp4",
        url: "https://example.invalid/anomaly", fileSize: 10, checksum: "fixture",
      } });
      await first.deviceCampaign.createMany({ data: [
        { campaign_id: campaign.id, device_id: active.id },
        { campaign_id: campaign.id, device_id: silent.id },
        { campaign_id: secondCampaign.id, device_id: active.id },
      ] });
      let offset = 0;
      const play = (screen, options = {}) => ({
        deviceId: screen.deviceId, videoId: asset.id, eventType: "play_confirm",
        verified: true, isSimulated: false,
        timestamp: new Date(Date.UTC(2024, 1, 15, 12, 0, offset++)), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(active), play(active), play(unrelated),
        play(silent, { verified: false }),
        play(silent, { eventType: "END" }),
        play(silent, { timestamp: new Date("2024-03-01T00:00:00Z") }),
      ] });
      const snapshot = () => first.playbackEvent.findMany({
        where: { videoId: asset.id }, orderBy: { timestamp: "asc" },
      });
      const before = await snapshot();
      assert.notEqual(active.id, active.deviceId);
      assert.notEqual(silent.id, silent.deviceId);
      const report = await instance.detectAnomalies(from, to);
      assert.equal(report.totalAssignedDevices, 2);
      assert.equal(report.devicesWithVerifiedPlays, 1);
      assert.equal(report.silentDevicesCount, 1);
      assert.deepEqual(report.silentDevices, [{
        deviceId: silent.id, taxiNumber: "ANOMALY-B",
        driverName: silentDriver.fullName,
      }]);
      assert.deepEqual(await snapshot(), before, "Anomaly reports are read-only");
      console.log("TAD_SILENT_DEVICE_HARDWARE_ID_PASS");
    });

    await runCase("commercial reports exclude simulated playback evidence", async () => {
      const instance = new FinanceService(first, {}, {}, {}, {}, {});
      const createDriver = isSimulated => first.driver.create({ data: {
        fullName: "Synthetic Commercial Identity",
        phone: "809" + String(sequence++), isSimulated,
      } });
      const real = await createDriver(false);
      const simulated = await createDriver(true);
      const device = (driverId, isSimulated) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId, isSimulated,
      } });
      const realDevice = await device(real.id, false);
      const simulatedDevice = await device(real.id, true);
      const deviceOfSimulated = await device(simulated.id, false);
      const unassigned = await device(null, false);
      const advertiser = await first.advertiser.create({ data: {
        companyName: "Synthetic Commercial Client",
        contactName: "Fixture Contact",
        email: "fixture-" + randomUUID() + "@example.invalid",
      } });
      const campaign = await first.campaign.create({ data: {
        name: "Synthetic Commercial Campaign", advertiser: advertiser.companyName,
        advertiserId: advertiser.id, status: "ACTIVE",
        startDate: new Date("2026-11-01T00:00:00Z"),
        endDate: new Date("2026-12-01T00:00:00Z"),
      } });
      const asset = await first.media.create({ data: {
        campaign_id: campaign.id, durationSeconds: 30,
      } });
      let offset = 0;
      const play = (screen, options = {}) => ({
        deviceId: screen.deviceId, videoId: asset.id, eventType: "play_confirm",
        verified: true, isSimulated: false,
        timestamp: new Date(Date.UTC(2026, 10, 15, 12, 0, offset++)), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(realDevice), play(realDevice), play(unassigned),
        play(realDevice, { isSimulated: true }),
        play(simulatedDevice), play(deviceOfSimulated),
        play(realDevice, { verified: false }), play(realDevice, { eventType: "END" }),
      ] });
      const snapshot = () => first.playbackEvent.findMany({
        where: { videoId: asset.id }, orderBy: { timestamp: "asc" },
      });
      const before = await snapshot();
      const reports = await instance.getCampaignBillingReport();
      const report = reports.find(row => row.campaignId === campaign.id);
      assert.ok(report);
      assert.equal(report.totalImpressions, 3);
      assert.equal(report.estimatedRevenue, 1500);
      let invoiceData;
      const originalTemplate = instance.generateInvoiceTemplate.bind(instance);
      instance.generateInvoiceTemplate = data => {
        invoiceData = data;
        return originalTemplate(data);
      };
      const html = await instance.generateInvoiceHtml(campaign.id);
      assert.equal(invoiceData.impressions, 3);
      assert.equal(invoiceData.subtotal, 1500);
      assert.equal(invoiceData.taxes, 270);
      assert.equal(invoiceData.total, 1770);
      assert.ok(html.includes('<td style="text-align: right">3</td>'));
      const csv = await instance.exportCampaignCsv(campaign.id);
      assert.ok(csv.includes("Impactos Totales,3\n"));
      assert.ok(csv.includes("Monto Total,RD$ 1500\n"));
      const allCsv = await instance.exportCampaignsCsv();
      assert.ok(allCsv.includes(campaign.id + ",Synthetic Commercial Campaign,ACTIVE,0,3,1500\n"));
      assert.deepEqual(await snapshot(), before, "Reports must not change playback evidence");
      console.log("TAD_COMMERCIAL_POP_SIMULATION_PASS");
    });

    await runCase("advertiser portal separates raw and verified playback evidence", async () => {
      const { AdvertisersService } = require("../src/modules/advertisers/advertisers.service.ts");
      const instance = new AdvertisersService(first, {});
      const createAdvertiser = () => first.advertiser.create({ data: {
        companyName: "Synthetic Portal Client", contactName: "Fixture Contact",
        email: "fixture-" + randomUUID() + "@example.invalid",
      } });
      const advertiser = await createAdvertiser();
      const other = await createAdvertiser();
      const today = new Date("2026-11-15T00:00:00Z");
      const createCampaign = owner => first.campaign.create({ data: {
        name: "Synthetic Portal Campaign", advertiser: owner.companyName,
        advertiserId: owner.id, status: "ACTIVE",
        startDate: new Date("2026-11-01T00:00:00Z"),
        endDate: new Date("2026-12-01T00:00:00Z"),
      } });
      const campaign = await createCampaign(advertiser);
      const otherCampaign = await createCampaign(other);
      const createVideo = campaignId => first.video.create({ data: {
        campaignId, title: "Fixture", url: "https://example.invalid/fixture", duration: 30,
      } });
      const video = await createVideo(campaign.id);
      const otherVideo = await createVideo(otherCampaign.id);
      const asset = await first.mediaAsset.create({ data: {
        campaignId: campaign.id, type: "video/mp4", filename: "fixture.mp4",
        url: "https://example.invalid/asset", fileSize: 10, checksum: "fixture",
      } });
      const createDriver = isSimulated => first.driver.create({ data: {
        fullName: "Synthetic Portal Identity", phone: "809" + String(sequence++),
        isSimulated,
      } });
      const real = await createDriver(false);
      const simulated = await createDriver(true);
      const device = (driverId, isSimulated = false) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId, isSimulated,
      } });
      const realDevice = await device(real.id);
      const historicDevice = await device(real.id);
      const simulatedDevice = await device(real.id, true);
      const deviceOfSimulated = await device(simulated.id);
      const unassigned = await device(null);
      let offset = 0;
      const play = (screen, videoId, options = {}) => ({
        deviceId: screen.deviceId, videoId, eventType: "play_confirm",
        verified: true, isSimulated: false,
        timestamp: new Date(today.getTime() + 1000 * offset++), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(realDevice, video.id), play(realDevice, asset.id),
        play(unassigned, asset.id),
        play(realDevice, video.id, { isSimulated: true }),
        play(simulatedDevice, video.id), play(deviceOfSimulated, video.id),
        play(realDevice, video.id, { verified: false }),
        play(realDevice, video.id, { eventType: "END" }),
        play(historicDevice, video.id, { timestamp: new Date(today.getTime() - 1000) }),
        play(realDevice, otherVideo.id),
      ] });
      const ids = await instance.getAdvertiserVideoIds(advertiser.id);
      assert.deepEqual(new Set(ids), new Set([video.id, asset.id]));
      assert.equal(await instance.getLiveImpressionsForCampaigns(ids, today), 7,
        "Legacy raw live count must not change");
      assert.deepEqual(await instance.getVerifiedPortalPlaybackEvidence(ids, today), {
        liveVerifiedImpressions: 3, allTimeVerifiedNodes: 3,
      });
      const otherIds = await instance.getAdvertiserVideoIds(other.id);
      assert.deepEqual(await instance.getVerifiedPortalPlaybackEvidence(otherIds, today), {
        liveVerifiedImpressions: 1, allTimeVerifiedNodes: 1,
      });
      assert.deepEqual(await instance.getVerifiedPortalPlaybackEvidence([], today), {
        liveVerifiedImpressions: 0, allTimeVerifiedNodes: 0,
      });
      assert.equal(await first.playbackEvent.count({
        where: { videoId: { in: [...ids, ...otherIds] } },
      }), 10);
      console.log("TAD_ADVERTISER_VERIFIED_PORTAL_EVIDENCE_PASS");
    });

    await runCase("verified reporting excludes simulated evidence across scopes", async () => {
      const { VerifiedMetricsService } = require("../src/modules/verified-metrics/verified-metrics.service.ts");
      const { UserRole } = require("../src/modules/auth/decorators/roles.decorator.ts");
      const instance = new VerifiedMetricsService(first);
      const from = new Date("2025-01-01T00:00:00Z");
      const to = new Date("2025-01-31T23:59:59Z");
      const owner = await first.advertiser.create({ data: {
        companyName: "Synthetic Verified Client", contactName: "Fixture",
        email: "fixture-" + randomUUID() + "@example.invalid",
      } });
      const other = await first.advertiser.create({ data: {
        companyName: "Other Verified Client", contactName: "Fixture",
        email: "fixture-" + randomUUID() + "@example.invalid",
      } });
      const campaign = await first.campaign.create({ data: {
        name: "Synthetic Verified Campaign", advertiser: owner.companyName,
        advertiserId: owner.id, status: "ACTIVE", startDate: from, endDate: to,
      } });
      const asset = await first.mediaAsset.create({ data: {
        campaignId: campaign.id, type: "video/mp4", filename: "fixture.mp4",
        url: "https://example.invalid/verified", fileSize: 10, checksum: "fixture",
      } });
      const createDriver = isSimulated => first.driver.create({ data: {
        fullName: "Synthetic Verified Driver", phone: "809" + String(sequence++),
        isSimulated,
      } });
      const real = await createDriver(false);
      const simulated = await createDriver(true);
      const createDevice = (driverId, isSimulated, taxiNumber) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId, isSimulated, taxiNumber,
      } });
      const screen = await createDevice(real.id, false, "VERIFIED-REAL");
      const syntheticScreen = await createDevice(real.id, true, "VERIFIED-SIM");
      const syntheticOwner = await createDevice(simulated.id, false, "VERIFIED-OWNER");
      const unassigned = await createDevice(null, false, "VERIFIED-UNASSIGNED");
      await first.deviceCampaign.createMany({ data: [screen, syntheticScreen, syntheticOwner, unassigned].map(d => ({
        campaign_id: campaign.id, device_id: d.id,
      })) });
      let offset = 0;
      const play = (device, options = {}) => ({
        deviceId: device.deviceId, videoId: asset.id, eventType: "play_confirm",
        verified: true, isSimulated: false,
        timestamp: new Date(Date.UTC(2025, 0, 15, 12, 0, offset++)), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(screen), play(screen), play(unassigned),
        play(screen, { isSimulated: true }), play(syntheticScreen),
        play(syntheticOwner), play(screen, { verified: false }),
        play(screen, { eventType: "END" }),
        play(screen, { timestamp: new Date("2025-02-01T00:00:00Z") }),
      ] });
      const snapshot = () => first.playbackEvent.findMany({
        where: { videoId: asset.id }, orderBy: { timestamp: "asc" },
      });
      const before = await snapshot();
      const report = await instance.getCampaignVerifiedStats(campaign.id, from, to, {
        role: UserRole.ADVERTISER, advertiserId: owner.id,
      });
      assert.equal(report.totalVerifiedPlays, 3);
      assert.equal(report.byMediaAsset[0].verifiedPlays, 3);
      assert.equal(report.byDevice.find(d => d.deviceId === screen.id).verifiedPlays, 2);
      assert.equal(report.byDevice.find(d => d.deviceId === syntheticScreen.id).verifiedPlays, 0);
      assert.equal(report.byDevice.find(d => d.deviceId === syntheticOwner.id).verifiedPlays, 0);
      await assert.rejects(instance.getCampaignVerifiedStats(campaign.id, from, to, {
        role: UserRole.ADVERTISER, advertiserId: other.id,
      }), err => err?.getStatus?.() === 404);
      const driverReport = await instance.getDriverVerifiedStats(real.id, from, to);
      assert.equal(driverReport.totalVerifiedPlays, 2);
      assert.equal(driverReport.campaignsPlayed, 1);
      assert.equal((await instance.getDriverVerifiedStats(simulated.id, from, to)).totalVerifiedPlays, 0);
      const global = await instance.getGlobalVerificationSummary(from, to);
      assert.equal(global.totalVerifiedPlays, 3);
      assert.equal(global.topDevices.length, 2);
      const top = global.topDevices.find(d => d.deviceId === screen.deviceId);
      assert.ok(top, "Global response must retain hardware device ID");
      assert.equal(top.taxiNumber, "VERIFIED-REAL");
      assert.equal(top.driverName, real.fullName);
      assert.equal(top.verifiedPlays, 2);
      assert.deepEqual(await snapshot(), before, "Verified reports are read-only");
      console.log("TAD_VERIFIED_METRICS_SIMULATION_PASS");
    });

    await runCase("BI reconciliation excludes simulated playback and includes final millisecond", async () => {
      const { BiService } = require("../src/modules/bi/bi.service.ts");
      const instance = new BiService(first);
      const start = new Date(2023, 11, 1);
      const next = new Date(2024, 0, 1);
      const last = new Date(next.getTime() - 1);
      const createDriver = isSimulated => first.driver.create({ data: {
        fullName: "Synthetic Reconciliation Driver", phone: "809" + String(sequence++),
        isSimulated,
      } });
      const real = await createDriver(false);
      const simulated = await createDriver(true);
      const other = await createDriver(false);
      const device = (driverId, isSimulated) => first.device.create({ data: {
        deviceId: "fixture-" + randomUUID(), driverId, isSimulated,
      } });
      const realDevice = await device(real.id, false);
      const simulatedDevice = await device(other.id, true);
      const simulatedOwnerDevice = await device(simulated.id, false);
      const unassigned = await device(null, false);
      const campaign = await first.campaign.create({ data: {
        name: "Synthetic Reconciliation Campaign", advertiser: "Fixture",
        status: "ACTIVE", startDate: start, endDate: last,
      } });
      const asset = await first.mediaAsset.create({ data: {
        campaignId: campaign.id, type: "video/mp4", filename: "fixture.mp4",
        url: "https://example.invalid/reconciliation", fileSize: 10, checksum: "fixture",
      } });
      await first.subscription.create({ data: {
        driverId: real.id, plan: "FIXTURE", amount: 6000, status: "ACTIVE",
        startDate: last, dueDate: next, validUntil: next,
      } });
      const pay = await first.payrollPayment.create({ data: {
        driverId: real.id, month: 12, year: 2023, amount: 123.45, status: "PENDING",
      } });
      let offset = 0;
      const play = (screen, options = {}) => ({
        deviceId: screen.deviceId, videoId: asset.id, eventType: "play_confirm",
        verified: true, isSimulated: false,
        timestamp: new Date(start.getTime() + 1000 * offset++), ...options,
      });
      await first.playbackEvent.createMany({ data: [
        play(realDevice), play(realDevice, { timestamp: last }),
        play(realDevice, { timestamp: next }),
        play(realDevice, { isSimulated: true }),
        play(realDevice, { verified: false }),
        play(realDevice, { eventType: "END" }),
        play(simulatedDevice), play(simulatedOwnerDevice), play(unassigned),
      ] });
      const snapshot = () => first.playbackEvent.findMany({
        where: { videoId: asset.id }, orderBy: { timestamp: "asc" },
      });
      const before = await snapshot();
      const report = () => first.reconciliationReport.findMany({
        where: { period: "2023-12", driverId: { in: [real.id, simulated.id, other.id] } },
      });
      await instance.generateReconciliationReport("2023-12");
      const rows = await report();
      assert.equal(rows.length, 3);
      const realRow = rows.find(row => row.driverId === real.id);
      assert.equal(realRow.totalPlaybacks, 2);
      assert.equal(realRow.subscriptionStatus, "ACTIVE");
      assert.equal(realRow.payrollDue, 123.45);
      assert.equal(realRow.payrollPaid, 0);
      assert.equal(realRow.revenueReceived, 0);
      assert.equal(realRow.discrepancyType, "LOW_DELIVERY");
      assert.equal(rows.find(row => row.driverId === simulated.id).totalPlaybacks, 0);
      assert.equal(rows.find(row => row.driverId === other.id).totalPlaybacks, 0);
      await instance.generateReconciliationReport("2023-12");
      const replay = await report();
      assert.equal(replay.length, 3);
      for (const row of rows) {
        const repeated = replay.find(item => item.id === row.id);
        assert.ok(repeated);
        assert.equal(repeated.totalPlaybacks, row.totalPlaybacks);
        assert.equal(repeated.payrollDue, row.payrollDue);
      }
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(await first.payrollPayment.findUniqueOrThrow({
        where: { id: pay.id },
      }), pay);
      console.log("TAD_BI_RECONCILIATION_SIMULATION_PASS");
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
