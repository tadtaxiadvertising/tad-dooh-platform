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
const db = "tad_auth001_link_fixture";
const container = "tad-auth001-link-" + randomUUID();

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

async function verify() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-auth001-link-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  const clients = [];
  try {
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", container,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    await waitReady();

    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    const { PrismaClient } = require("@prisma/client");
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    clients.push(new PrismaClient({ datasources: { db: { url: url.href } } }));
    const [first, second] = clients;
    await first.$connect();
    const databaseIdentity = await first.$queryRawUnsafe(
      "SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    assert.deepEqual(databaseIdentity, [{ db, socket: true }], "Refusing non-fixture or TCP connection");

    const prismaCli = require.resolve("prisma/build/index.js");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff",
      "--from-empty", "--to-schema-datamodel", schema, "--script"],
    { cwd: api, env: { ...process.env, DATABASE_URL: url.href }, timeout: 60000,
      maxBuffer: 4 * 1024 * 1024 });
    await sql(selectFixtureDDL(diff.stdout));

    require("reflect-metadata");
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    const { finalizeVerifiedDriverRegistration: finalize } =
      require("../src/modules/auth/driver-registration-finalizer.candidate.ts");
    const jwt = require("jsonwebtoken");
    const marker = { tad_driver_registration: "new-driver:v1" };
    function identity(phone, changes = {}) {
      const id = randomUUID();
      const user = { id, phone, phone_confirmed_at: "2026-01-01T00:00:00Z",
        is_anonymous: false, app_metadata: marker, ...changes };
      const token = jwt.sign({ sub: id, role: "authenticated", aud: "authenticated",
        session_id: randomUUID() }, "synthetic-fixture-signing-key", { expiresIn: "5m" });
      return { id, token, provider: { createIsolatedAnonClient: () => ({
        auth: { getUser: async supplied => {
          assert.equal(supplied, token);
          return { data: { user }, error: null };
        } },
      }) } };
    }
    const run = (client, who, name = "Synthetic Driver") =>
      finalize(who.provider, client, who.token, name);
    const failures = [];
    async function test(label, fn) {
      try { await fn(); console.log("PASS " + label); }
      catch (error) { failures.push(label); console.error("FAIL " + label + ": " + error.message); }
    }

    await test("new registration then replay preserves the exact business row", async () => {
      const who = identity("18095550101");
      const initial = await run(first, who);
      assert.equal(initial.kind, "linked");
      const row = await second.driver.findUniqueOrThrow({ where: { authUserId: who.id } });
      assert.equal(row.phone, "+18095550101");
      assert.equal(row.password, null);
      assert.equal(row.contractAccepted, false);
      assert.equal(row.subscriptionPaid, false);
      assert.equal(row.status, "PENDIENTE_PAGO");
      assert.equal((await run(second, who, "Different Name")).driverId, initial.driverId);
      assert.deepEqual(await first.driver.findUniqueOrThrow({ where: { id: row.id } }), row);
    });

    await test("concurrent same subject converges on one driver", async () => {
      const who = identity("18095550102");
      const [a,b] = await Promise.all([run(first, who), run(second, who)]);
      assert.equal(a.kind, "linked");
      assert.deepEqual(a,b);
      assert.equal(await first.driver.count({ where: { authUserId: who.id } }), 1);
    });

    await test("same subject committed between lookup and phone probe is replayed", async () => {
      const who = identity("18095550108");
      let interleaved = false;
      const interleavingClient = { $transaction: (work, options) =>
        first.$transaction(tx => {
          const driver = new Proxy(tx.driver, {
            get(delegate, method) {
              const value = Reflect.get(delegate, method, delegate);
              if (method === "findUnique") return async (...args) => {
                const result = await value.apply(delegate, args);
                if (!interleaved) {
                  assert.equal(result, null);
                  interleaved = true;
                  assert.equal((await run(second, who)).kind, "linked");
                }
                return result;
              };
              return typeof value === "function" ? value.bind(delegate) : value;
            },
          });
          return work(new Proxy(tx, {
            get(target, method) {
              if (method === "driver") return driver;
              const value = Reflect.get(target, method, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          }));
        }, options) };
      const recovered = await run(interleavingClient, who);
      assert.equal(interleaved, true);
      assert.equal(recovered.kind, "linked");
      const persisted = await second.driver.findUniqueOrThrow({ where: { authUserId: who.id } });
      assert.equal(recovered.driverId, persisted.id);
      assert.equal(await first.driver.count({ where: { authUserId: who.id } }), 1);
    });

    await test("concurrent different subjects with same phone cannot share a driver", async () => {
      const a = identity("18095550103");
      const b = identity("18095550103");
      const result = await Promise.all([run(first,a), run(second,b)]);
      assert.deepEqual(result.map(x => x.kind).sort(), ["conflict","linked"]);
      assert.equal(await first.driver.count({ where: { phone: "+18095550103" } }), 1);
    });

    await test("noncanonical existing driver is not linked or overwritten", async () => {
      const prior = await first.driver.create({ data: { phone: "(809) 555-0104",
        fullName: "Synthetic Legacy", password: "synthetic-placeholder-not-a-real-hash" } });
      assert.deepEqual(await run(second, identity("18095550104")), { kind: "conflict" });
      assert.deepEqual(await first.driver.findUniqueOrThrow({ where: { id: prior.id } }), prior);
    });

    await test("invalid provider proof never creates a row", async () => {
      const before = await first.driver.count();
      for (const change of [
        { phone_confirmed_at: null }, { is_anonymous: true },
        { app_metadata: {} }, { app_metadata: { ...marker, role: "ADMIN" } },
        { app_metadata: { ...marker, entityId: randomUUID() } },
        { app_metadata: { ...marker, tad_onboarding_reservation: "fixture" } },
        { app_metadata: {}, user_metadata: marker },
      ]) {
        assert.deepEqual(await run(first, identity("18095550105",change)), { kind: "denied" });
      }
      assert.equal(await first.driver.count(), before);
    });

    await test("failed database insert is recoverable without deleting identity", async () => {
      const who = identity("18095550106");
      await sql(`CREATE FUNCTION public.auth001_fixture_reject() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.phone = '+18095550106' THEN RAISE EXCEPTION 'AUTH001_FIXTURE_FAILURE'; END IF;
        RETURN NEW; END; $$;
        CREATE TRIGGER auth001_fixture_reject BEFORE INSERT ON public.drivers
        FOR EACH ROW EXECUTE FUNCTION public.auth001_fixture_reject();`);
      try {
        assert.deepEqual(await run(first,who), { kind: "retry-required" });
        assert.equal(await second.driver.count({where:{authUserId:who.id}}),0);
      } finally {
        await sql("DROP TRIGGER auth001_fixture_reject ON public.drivers; DROP FUNCTION public.auth001_fixture_reject();");
      }
      assert.equal((await run(second,who)).kind,"linked");
      assert.equal(await first.driver.count({where:{authUserId:who.id}}),1);
    });

    await test("lost commit acknowledgement is recovered by the same verified subject", async () => {
      const who = identity("18095550107");
      const lost = { $transaction: async (...args) => {
        await first.$transaction(...args);
        throw new Error("AUTH001_FIXTURE_ACK_LOST");
      } };
      assert.deepEqual(await run(lost,who),{kind:"retry-required"});
      const persisted = await second.driver.findUniqueOrThrow({where:{authUserId:who.id}});
      assert.deepEqual(await run(second,who),{kind:"linked",driverId:persisted.id});
      assert.equal(await first.driver.count({where:{authUserId:who.id}}),1);
    });

    assert.equal(await first.wallet.count(),0);
    assert.equal(await first.financialTransaction.count(),0);
    assert.equal(await first.payrollPayment.count(),0);
    if (failures.length) throw new Error("AUTH001 contracts failed: " + failures.join(", "));
    console.log("TAD_AUTH001_LINK_RECOVERY_PASS");
  } finally {
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    try {
      await docker(["stop", "--time", "10", container], 20000);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        await docker(["rm", "-f", container]);
        throw error;
      }
    }
    fs.rmdirSync(socket);
    fs.rmdirSync(directory);
    for (const result of disconnected) if (result.status === "rejected") throw result.reason;
  }
}

if (process.platform !== "linux" || process.argv.length !== 3 ||
    process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_AUTH001_LINK_RECOVERY_FAIL:", error.message);
    process.exitCode = 1;
  });
}
