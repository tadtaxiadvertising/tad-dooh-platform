"use strict";
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const exec = promisify(execFile);
const name = "tad-invoice-doc-" + randomUUID();
const db = "tad_invoice_doc_fixture";
const api = path.resolve(__dirname, "..");
const docker = (args, timeout = 30000) => exec("docker", ["--host", "unix:///var/run/docker.sock", ...args], { timeout, maxBuffer: 4194304 });
async function sql(s) {
  return (await docker(["exec", name, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-c", s])).stdout.trim();
}
async function verify() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-invoice-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  let client;
  let expanded;
  let generationDirectory;
  try {
    await docker(["run", "-d", "--network", "none", "--name", name, "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql", "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db, "postgres:16"], 180000);
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try { ready = await sql("SELECT current_database() || ':' || current_setting('listen_addresses')") === db + ":*"; } catch {}
      if (ready) break;
      await delay(500);
    }
    assert.ok(ready, "fixture readiness");
    const diff = await exec(process.execPath, [require.resolve("prisma/build/index.js"), "migrate", "diff", "--from-empty", "--to-schema-datamodel", path.join(api, "prisma/schema.prisma"), "--script"], { cwd: api, env: {...process.env, DATABASE_URL: "postgresql://fixture@127.0.0.1:1/fixture"}, timeout: 60000, maxBuffer: 4194304 });
    const statements = diff.stdout.split(";").map(s => s.split("\n").filter(l => !l.trim().startsWith("--")).join("\n").trim()).filter(Boolean);
    const tables = ["advertisers", "invoices"];
    const ddl = tables.map(t => {
      const matches = statements.filter(s => s.startsWith('CREATE TABLE "' + t + '" ('));
      assert.equal(matches.length, 1);
      return matches[0];
    });
    for (const s of statements) {
      const index = s.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
      const fk = s.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT .* REFERENCES "([^"]+)"/);
      if ((index && tables.includes(index[1])) || (fk && tables.includes(fk[1]) && tables.includes(fk[2]))) ddl.push(s);
    }
    await sql(ddl.join(";\n") + ";");
    const owner = "00000000-0000-4000-8000-000000000001";
    await sql("INSERT INTO advertisers (id,company_name,contact_name,email,updated_at) VALUES ('" + owner + "','Fixture','Contact','fixture@example.invalid',now())");
    const insert = (n, status, ref) => "INSERT INTO invoices (id,advertiser_id,issue_date,due_date,subtotal,tax_amount,total_amount,status,pdf_url,updated_at) VALUES ('00000000-0000-4000-8000-" + String(n).padStart(12,"0") + "','" + owner + "',now(),now(),100,18,118,'" + status + "'," + ref + ",now())";
    await sql(insert(2,"PAID","'PAID-synthetic'") + ";" + insert(3,"PROFORMA","'PROFORMA-synthetic'") + ";" + insert(4,"PENDING","NULL"));
    const snapshot = () => sql("SELECT jsonb_agg(to_jsonb(i)-'document_path'-'document_status' ORDER BY id)::text FROM invoices i");
    const before = await snapshot();
    const indexes = () => sql("SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND tablename='invoices' ORDER BY indexname");
    const oldIndexes = await indexes();
    const candidate = fs.readFileSync(path.join(api,"../../docs/architecture/fixtures/invoice-document-expand-726.sql"),"utf8");
    const columns = () => sql("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='invoices' AND column_name IN ('document_path','document_status')");
    assert.equal(await columns(),"0");
    // Force an error after DDL inside its transaction; connection exit rolls back.
    assert.ok(candidate.includes("COMMIT;"));
    await assert.rejects(sql(candidate.replace("COMMIT;", "SELECT 1/0; COMMIT;")), /division by zero/);
    assert.equal(await columns(),"0");
    assert.equal(await snapshot(),before);
    // Synchronize on a real granted lock, not an arbitrary startup delay.
    const holder = sql("BEGIN; LOCK TABLE public.invoices IN ACCESS SHARE MODE; SELECT pg_sleep(8); COMMIT;").then(() => null, error => error);
    try {
      let locked = false;
      for (let i = 0; i < 40; i++) {
        if (await sql("SELECT count(*) FROM pg_locks WHERE relation='public.invoices'::regclass AND mode='AccessShareLock' AND granted AND pid<>pg_backend_pid()") === "1") {
          locked = true;
          break;
        }
        await delay(50);
      }
      assert.ok(locked, "concurrent lock acquired");
      await assert.rejects(sql(candidate), /canceling statement due to lock timeout/);
      assert.equal(await columns(),"0");
      assert.equal(await snapshot(),before);
    } finally {
      const failure = await holder;
      if (failure) throw failure;
    }
    await sql(candidate);
    assert.equal(await columns(),"2");
    assert.equal(await snapshot(),before);
    assert.equal(await indexes(),oldIndexes);
    assert.equal(await sql("SELECT count(*) FROM invoices WHERE document_path IS NULL AND document_status IS NULL"),"3");
    await sql(insert(5,"PENDING","NULL"));
    assert.equal(await sql("SELECT count(*) FROM invoices WHERE document_path IS NULL AND document_status IS NULL"),"4");
    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("sslmode", "disable");
    process.env.DATABASE_URL = url.href;
    const { PrismaClient } = require("@prisma/client");
    client = new PrismaClient({ datasources: { db: { url: url.href } } });
    const paid = await client.invoice.findUniqueOrThrow({ where: { id: "00000000-0000-4000-8000-000000000002" } });
    assert.equal(paid.pdfUrl, "PAID-synthetic");
    assert.equal(paid.totalAmount, 118);
    assert.equal(paid.status, "PAID");
    const created = await client.invoice.create({ data: { advertiserId: owner, dueDate: new Date(), subtotal: 100, taxAmount: 18, totalAmount: 118, status: "PENDING" } });
    await client.invoice.update({ where: { id: created.id }, data: { status: "PAID", pdfUrl: "PAID-prisma-fixture" } });
    const updated = await client.invoice.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(updated.pdfUrl, "PAID-prisma-fixture");
    assert.equal(updated.totalAmount, 118);
    await sql("ALTER TABLE public.invoices ADD COLUMN document_sha256 TEXT CHECK (document_sha256 IS NULL OR document_sha256 ~ '^[0-9a-f]{64}$')");
    const schema = fs.readFileSync(path.join(api, "prisma/schema.prisma"), "utf8");
    const invoice = schema.match(/model Invoice \{[\s\S]*?\n\}/);
    assert.ok(invoice);
    assert.ok(!invoice[0].includes("documentPath"));
    const output = path.join(directory, "expanded-client");
    const candidateSchema = schema.replace(invoice[0], invoice[0].replace("  pdfUrl", '  documentPath String? @map("document_path")\n  documentStatus String? @map("document_status")\n  documentSha256 String? @map("document_sha256")\n  pdfUrl')).replace(/generator client \{/, 'generator client {\n  output = ' + JSON.stringify(output));
    // Resolve the installed pnpm client from the API workspace, not /tmp.
    generationDirectory = fs.mkdtempSync(path.join(api, ".invoice-prisma-fixture-"));
    const schemaPath = path.join(generationDirectory, "candidate.prisma");
    fs.writeFileSync(schemaPath, candidateSchema);
    await exec(process.execPath, [require.resolve("prisma/build/index.js"), "generate", "--schema", schemaPath], { cwd: api, env: {...process.env, PRISMA_GENERATE_SKIP_AUTOINSTALL: "true"}, timeout: 60000, maxBuffer: 4194304 });
    const { PrismaClient: ExpandedClient } = require(output);
    expanded = new ExpandedClient({ datasources: { db: { url: url.href } } });
    const historical = await expanded.invoice.findUniqueOrThrow({ where: { id: paid.id } });
    assert.equal(historical.documentPath, null);
    assert.equal(historical.documentStatus, null);
    const documentPath = owner + "/" + created.id + ".pdf";
    await expanded.invoice.update({ where: { id: created.id }, data: { documentPath, documentStatus: "READY" } });
    await client.invoice.update({ where: { id: created.id }, data: { status: "OVERDUE" } });
    const both = await expanded.invoice.findUniqueOrThrow({ where: { id: created.id } });
    assert.equal(both.documentPath, documentPath);
    assert.equal(both.documentStatus, "READY");
    assert.equal(both.status, "OVERDUE");
    assert.equal(both.pdfUrl, "PAID-prisma-fixture");
    assert.equal(both.totalAmount, 118);
    assert.equal(await expanded.invoice.findFirst({ where: { id: created.id, advertiserId: "00000000-0000-4000-8000-000000000099" } }), null);
    await expanded.invoice.update({ where: { id: created.id }, data: { documentStatus: "PENDING" } });
    assert.equal((await client.invoice.findUniqueOrThrow({ where: { id: created.id } })).totalAmount, 118);
    assert.equal(await sql("SELECT count(*) FROM invoices WHERE document_path IS NULL AND document_status IS NULL"), "4");
    // Candidate metadata publication only; no object storage calls.
    const scope = { id: created.id, advertiserId: owner };
    const publish = async (dbClient, advertiserId, documentSha256 = null) => {
      const result = await dbClient.invoice.updateMany({
        where: { id: created.id, advertiserId, documentStatus: "PENDING", documentPath, documentSha256 },
        data: { documentStatus: "READY" },
      });
      return result.count;
    };
    const peer = new ExpandedClient({ datasources: { db: { url: url.href } } });
    try {
      assert.equal(await publish(peer, "00000000-0000-4000-8000-000000000099"), 0);
      const outcomes = await Promise.all([publish(expanded, owner), publish(peer, owner)]);
      assert.deepEqual(outcomes.sort(), [0, 1]);
      assert.equal(await publish(peer, owner), 0);
      const persisted = await peer.invoice.findUniqueOrThrow({ where: scope });
      assert.equal(persisted.documentPath, documentPath);
      assert.equal(persisted.documentStatus, "READY");
      assert.equal(persisted.pdfUrl, "PAID-prisma-fixture");
      assert.equal(persisted.totalAmount, 118);
      assert.equal(persisted.status, "OVERDUE");
      // Simulated immutable storage; real PostgreSQL metadata.
      const { createHash } = require("node:crypto");
      const digest = bytes => createHash("sha256").update(bytes).digest("hex");
      const expected = Buffer.from("%PDF-fixture");
      const expectedHash = digest(expected);
      const objects = new Map();
      assert.equal(historical.documentSha256, null);
      await assert.rejects(expanded.invoice.update({ where: scope, data: { documentSha256: "invalid" } }));
      await expanded.invoice.update({ where: scope, data: { documentStatus: "PENDING", documentSha256: expectedHash } });
      assert.equal(await publish(peer, owner, "0".repeat(64)), 0);
      await client.invoice.update({ where: { id: created.id }, data: { status: "OVERDUE" } });
      async function recover(dbClient, advertiserId, interrupt) {
        const row = await dbClient.invoice.findFirst({ where: { id: created.id, advertiserId } });
        if (!row || row.documentPath !== documentPath || !["PENDING", "READY"].includes(row.documentStatus)) throw new Error("DOCUMENT_UNAVAILABLE");
        if (!/^[0-9a-f]{64}$/.test(row.documentSha256 || "")) throw new Error("DOCUMENT_UNAVAILABLE");
        if (!objects.has(documentPath)) {
          if (row.documentStatus === "READY") throw new Error("DOCUMENT_MISSING");
          objects.set(documentPath, Buffer.from(expected));
        }
        if (digest(objects.get(documentPath)) !== row.documentSha256) throw new Error("DOCUMENT_CONFLICT");
        if (interrupt === "after-upload") throw new Error("INTERRUPTED");
        const count = await publish(dbClient, advertiserId, row.documentSha256);
        if (interrupt === "after-commit") throw new Error("INTERRUPTED");
        const current = await dbClient.invoice.findFirst({ where: { id: created.id, advertiserId } });
        if (current?.documentStatus !== "READY" || current.documentPath !== documentPath || current.documentSha256 !== row.documentSha256) throw new Error("DOCUMENT_UNAVAILABLE");
        return count;
      }
      await assert.rejects(recover(peer, "00000000-0000-4000-8000-000000000099"), /DOCUMENT_UNAVAILABLE/);
      assert.equal(objects.size, 0);
      await assert.rejects(recover(expanded, owner, "after-upload"), /INTERRUPTED/);
      assert.equal((await peer.invoice.findUniqueOrThrow({ where: scope })).documentStatus, "PENDING");
      objects.set(documentPath, Buffer.from("incompatible"));
      await assert.rejects(recover(peer, owner), /DOCUMENT_CONFLICT/);
      assert.equal((await peer.invoice.findUniqueOrThrow({ where: scope })).documentStatus, "PENDING");
      objects.set(documentPath, Buffer.from(expected));
      await assert.rejects(recover(peer, owner, "after-commit"), /INTERRUPTED/);
      assert.equal(await recover(expanded, owner), 0);
      assert.equal(objects.size, 1);
      objects.delete(documentPath);
      await assert.rejects(recover(peer, owner), /DOCUMENT_MISSING/);
      const recovered = await peer.invoice.findUniqueOrThrow({ where: scope });
      assert.equal(recovered.documentStatus, "READY");
      assert.equal(recovered.documentSha256, expectedHash);
      assert.equal(recovered.pdfUrl, "PAID-prisma-fixture");
      assert.equal(recovered.totalAmount, 118);
      assert.equal(recovered.status, "OVERDUE");
      // Separate OS processes, persistent local object, disposable database.
      const objectFile = path.join(directory, "document-fixture.pdf");
      await expanded.invoice.update({ where: scope, data: { documentStatus: "PENDING" } });
      const child = String.raw`
        const fs = require("node:fs");
        const { createHash } = require("node:crypto");
        const assert = require("node:assert/strict");
        const [output, url, owner, id, file, mode] = process.argv.slice(1);
        const { PrismaClient } = require(output);
        const db = new PrismaClient({ datasources: { db: { url } } });
        async function run() {
          const row = await db.invoice.findFirstOrThrow({ where: { id, advertiserId: owner } });
          assert.equal(row.documentPath, owner + "/" + id + ".pdf");
          assert.match(row.documentSha256, /^[0-9a-f]{64}$/);
          if (["upload", "partial", "writer"].includes(mode)) {
            assert.equal(row.documentStatus, "PENDING");
            const bytes = Buffer.from("%PDF-fixture");
            assert.equal(createHash("sha256").update(bytes).digest("hex"), row.documentSha256);
            const temp = file + "." + process.pid + ".tmp";
            const fd = fs.openSync(temp, "wx", 0o600);
            try {
              if (mode === "partial") {
                fs.writeFileSync(fd, bytes.subarray(0, 4));
                fs.fsyncSync(fd);
                process.kill(process.pid, "SIGKILL");
              }
              fs.writeFileSync(fd, bytes);
              fs.fsyncSync(fd);
            } finally { fs.closeSync(fd); }
            try {
              assert.equal(createHash("sha256").update(fs.readFileSync(temp)).digest("hex"), row.documentSha256);
              let created = true;
              try { fs.linkSync(temp, file); } catch (e) {
                if (e.code !== "EEXIST") throw e;
                created = false;
              }
              assert.equal(createHash("sha256").update(fs.readFileSync(file)).digest("hex"), row.documentSha256);
              const dir = fs.openSync(require("node:path").dirname(file), "r");
              try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
              if (mode === "writer") { console.log(created ? "CREATED" : "EXISTS"); return; }
            } finally { fs.unlinkSync(temp); }
            process.kill(process.pid, "SIGKILL");
          }
          assert.ok(["PENDING", "READY"].includes(row.documentStatus));
          assert.equal(createHash("sha256").update(fs.readFileSync(file)).digest("hex"), row.documentSha256);
          const result = await db.invoice.updateMany({ where: { id, advertiserId: owner, documentPath: row.documentPath, documentSha256: row.documentSha256, documentStatus: "PENDING" }, data: { documentStatus: "READY" } });
          if (mode === "commit") {
            assert.equal(result.count, 1);
            process.kill(process.pid, "SIGKILL");
          }
          assert.equal(result.count, 0);
          const current = await db.invoice.findFirstOrThrow({ where: { id, advertiserId: owner } });
          assert.equal(current.documentStatus, "READY");
          assert.equal(current.documentSha256, row.documentSha256);
          console.log("REPLAY_OK");
        }
        run().finally(() => db.$disconnect()).catch(e => { console.error(e.message); process.exitCode = 1; });
      `;
      const runChild = mode => exec(process.execPath, ["-e", child, output, url.href, owner, created.id, objectFile, mode], { timeout: 20000 });
      try {
        await assert.rejects(runChild("partial"), e => e.signal === "SIGKILL" && !e.killed);
        assert.equal(fs.existsSync(objectFile), false);
        assert.equal((await peer.invoice.findUniqueOrThrow({ where: scope })).documentStatus, "PENDING");
        const stale = fs.readdirSync(directory).filter(name => /^document-fixture\.pdf\.\d+\.tmp$/.test(name));
        assert.equal(stale.length, 1);
        assert.equal(fs.readFileSync(path.join(directory, stale[0])).length, 4);
        await assert.rejects(runChild("commit"), e => e.code === 1);
        assert.equal((await peer.invoice.findUniqueOrThrow({ where: scope })).documentStatus, "PENDING");
        const writers = await Promise.all([runChild("writer"), runChild("writer")]);
        assert.deepEqual(writers.map(x => x.stdout.trim()).sort(), ["CREATED", "EXISTS"]);
        assert.equal(digest(fs.readFileSync(objectFile)), expectedHash);
        fs.unlinkSync(path.join(directory, stale[0]));
        await assert.rejects(runChild("upload"), e => e.signal === "SIGKILL" && !e.killed);
        assert.equal((await peer.invoice.findUniqueOrThrow({ where: scope })).documentStatus, "PENDING");
        await assert.rejects(runChild("commit"), e => e.signal === "SIGKILL" && !e.killed);
        assert.equal((await runChild("replay")).stdout.trim(), "REPLAY_OK");
        const final = await peer.invoice.findUniqueOrThrow({ where: scope });
        assert.equal(final.documentStatus, "READY");
        assert.equal(final.documentSha256, expectedHash);
        assert.equal(final.pdfUrl, "PAID-prisma-fixture");
        assert.equal(final.totalAmount, 118);
        assert.equal(final.status, "OVERDUE");
        // Install the candidate guard only after earlier fault-injection scenarios.
        await sql(`
          CREATE FUNCTION public.fixture_invoice_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $guard$
          BEGIN
            IF OLD.document_sha256 IS NOT NULL AND
              (NEW.document_sha256 IS DISTINCT FROM OLD.document_sha256 OR
               NEW.document_path IS DISTINCT FROM OLD.document_path OR
               NEW.advertiser_id IS DISTINCT FROM OLD.advertiser_id OR
               NEW.id IS DISTINCT FROM OLD.id) THEN
              RAISE EXCEPTION 'DOCUMENT_IDENTITY_IMMUTABLE';
            END IF;
            IF OLD.document_status = 'READY' AND NEW.document_status IS DISTINCT FROM 'READY' THEN
              RAISE EXCEPTION 'DOCUMENT_STATE_IMMUTABLE';
            END IF;
            IF NEW.document_status = 'READY' AND
              (NEW.document_sha256 IS NULL OR NEW.document_path IS DISTINCT FROM NEW.advertiser_id::text || '/' || NEW.id::text || '.pdf') THEN
              RAISE EXCEPTION 'DOCUMENT_IDENTITY_REQUIRED';
            END IF;
            RETURN NEW;
          END;
          $guard$;
          CREATE TRIGGER fixture_invoice_identity_guard BEFORE INSERT OR UPDATE ON public.invoices
          FOR EACH ROW EXECUTE FUNCTION public.fixture_invoice_identity_guard();
        `);
        for (const data of [
          { documentSha256: "0".repeat(64) },
          { documentSha256: null },
          { documentPath: "other.pdf" },
          { documentStatus: "PENDING" },
          { documentStatus: null },
        ]) {
          await assert.rejects(peer.invoice.update({ where: scope, data }), /DOCUMENT_(IDENTITY|STATE)_IMMUTABLE/);
        }
        await assert.rejects(expanded.invoice.update({ where: { id: paid.id }, data: { documentStatus: "READY" } }), /DOCUMENT_IDENTITY_REQUIRED/);
        await client.invoice.update({ where: { id: created.id }, data: { status: "PAID" } });
        const guarded = await peer.invoice.findUniqueOrThrow({ where: scope });
        assert.equal(guarded.status, "PAID");
        assert.equal(guarded.documentStatus, "READY");
        assert.equal(guarded.documentSha256, expectedHash);
        assert.equal(guarded.documentPath, documentPath);
        assert.equal(guarded.pdfUrl, "PAID-prisma-fixture");
        assert.equal(guarded.totalAmount, 118);
        // Compile the same download contract used by the HTTP fixture.
        const contractDir = path.join(directory, "download-contract");
        try {
          await exec(process.execPath, [require.resolve("typescript/bin/tsc"), "--strict", "--target", "ES2022", "--module", "commonjs", "--outDir", contractDir, path.join(api, "scripts/private-invoice/private-invoice-contract.ts")], { cwd: api, timeout: 60000, maxBuffer: 4194304 });
          const { issueDownload } = require(path.join(contractDir, "private-invoice-contract.js"));
          const origin = "https://storage.example.test";
          const signed = origin + "/storage/v1/object/sign/invoices/" + documentPath + "?token=synthetic";
          const calls = [];
          const deps = {
            principal: { role: "ADVERTISER", entityId: owner },
            advertiserId: owner,
            invoiceId: created.id,
            storageOrigin: origin,
            repository: {
              findOwned: ({ advertiserId, invoiceId }) => peer.invoice.findFirst({
                where: { id: invoiceId, advertiserId },
                select: { id: true, advertiserId: true, documentPath: true, documentStatus: true, documentSha256: true },
              }),
            },
            storage: {
              getBucket: async id => { calls.push(["bucket", id]); return { id, public: false }; },
              sign: async (...args) => { calls.push(["sign", ...args]); return signed; },
            },
          };
          assert.equal(await issueDownload(deps), signed);
          assert.deepEqual(calls, [["bucket", "invoices"], ["sign", "invoices", documentPath, 60]]);
          calls.length = 0;
          const other = "00000000-0000-4000-8000-000000000099";
          await assert.rejects(issueDownload({ ...deps, advertiserId: other, principal: { role: "ADVERTISER", entityId: other } }), /INVOICE_DOCUMENT_UNAVAILABLE/);
          await assert.rejects(issueDownload({ ...deps, invoiceId: paid.id }), /INVOICE_DOCUMENT_UNAVAILABLE/);
          await assert.rejects(issueDownload({ ...deps, invoiceId: other }), /INVOICE_DOCUMENT_UNAVAILABLE/);
          assert.deepEqual(calls, []);
          assert.deepEqual(await peer.invoice.findUniqueOrThrow({ where: scope }), guarded);
        } finally {
          fs.rmSync(contractDir, { recursive: true, force: true });
        }

      } finally {
        fs.rmSync(objectFile, { force: true });
        for (const entry of fs.readdirSync(directory)) {
          if (/^document-fixture\.pdf\.\d+\.tmp$/.test(entry)) fs.unlinkSync(path.join(directory, entry));
        }
      }
    } finally {
      await peer.$disconnect();
    }

  } finally {
    try {
      try {
        if (expanded) await expanded.$disconnect();
      } finally {
        if (client) await client.$disconnect();
      }
    } finally {
      try {
        // Stop PostgreSQL gracefully so its own user removes the Unix socket.
        await docker(["stop", "--time", "20", name], 30000).catch(e => { if (!String(e.stderr).includes("No such container")) throw e; });
        await docker(["rm", "-f", name]).catch(e => { if (!String(e.stderr).includes("No such container")) throw e; });
      } finally {
        for (const entry of fs.readdirSync(socket)) {
          fs.unlinkSync(path.join(socket, entry));
        }
        fs.rmdirSync(socket);
        fs.rmSync(path.join(directory, "expanded-client"), { recursive: true, force: true });
        if (generationDirectory) fs.rmSync(generationDirectory, { recursive: true, force: true });
        fs.rmdirSync(directory);
      }
    }
  }
  console.log("TAD_INVOICE_PRISMA_DOWNLOAD_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_ATOMIC_FILE_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_IDENTITY_GUARD_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_PROCESS_RECOVERY_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_DURABLE_DIGEST_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_RECOVERY_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_CAS_FIXTURE_PASS");
  console.log("TAD_INVOICE_PRISMA_DUAL_COMPAT_FIXTURE_PASS");
  console.log("TAD_INVOICE_PRISMA_LEGACY_COMPAT_FIXTURE_PASS");
  console.log("TAD_INVOICE_DOCUMENT_EXPAND_FIXTURE_PASS");
}
if (process.argv.length !== 3 || process.argv[2] !== "--isolated-docker") throw new Error("Explicit isolated fixture mode required");
verify().catch(e => { console.error(e.message); process.exitCode = 1; });
