"use strict";

// Run real OnboardingService + generated Prisma against our own disposable DB.
// The only fake dependency is Auth admin. Never use ambient DATABASE_URL.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const exec = promisify(execFile);
const api = path.resolve(__dirname, "..");
const schema = path.join(api, "prisma/schema.prisma");
const db = "tad_onboarding_prisma_fixture";
const namespace = "public-advertiser-onboarding:single-use:v1";
const name = "tad-onboarding-prisma-" + randomUUID();

const storageKey = attempt => createHash("sha256")
  .update(JSON.stringify([namespace, attempt.toLowerCase()])).digest("hex");

function docker(args, timeout = 20000) {
  return exec("docker", ["--host", "unix:///var/run/docker.sock", ...args],
    { timeout, maxBuffer: 4 * 1024 * 1024 });
}

async function sql(statement) {
  const result = await docker(["exec", name, "psql", "-X", "-qAt",
    "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", db, "-c", statement]);
  return result.stdout.trim();
}

async function waitReady() {
  const deadline = Date.now() + 60000;
  do {
    try {
      if (await sql("SELECT current_database() || ':' || current_setting('listen_addresses')") === db + ":*") return;
    } catch { /* Initialization may still be running. */ }
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error("Fixture PostgreSQL did not become ready");
}

function selectFixtureDDL(full) {
  // Generate physical table definitions from the real schema. Select just the
  // three tables touched by this test, not unrelated PostGIS or finance DDL.
  const statements = full.split(";").map(part =>
    part.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").trim()
  ).filter(Boolean);
  const selected = [];
  for (const table of ["advertisers", "campaigns", "videos", "media", "media_assets"]) {
    const matches = statements.filter(s => s.startsWith('CREATE TABLE "' + table + '" ('));
    assert.equal(matches.length, 1, "Missing generated table " + table);
    selected.push(matches[0]);
  }
  const emailIndex = statements.filter(s =>
    /^CREATE UNIQUE INDEX "[^"]+" ON "advertisers"\("email"\)$/.test(s));
  assert.equal(emailIndex.length, 1, "Missing advertiser email unique index");
  selected.push(emailIndex[0]);
  for (const [child, parent] of [["campaigns", "advertisers"], ["videos", "campaigns"]]) {
    const matches = statements.filter(s => s.startsWith('ALTER TABLE "' + child + '" ADD CONSTRAINT ') &&
      s.includes(' REFERENCES "' + parent + '"('));
    assert.equal(matches.length, 1, "Missing generated FK " + child + " -> " + parent);
    selected.push(matches[0]);
  }
  return selected.join(";\n") + ";";
}

async function verify() {
  // Parent directory remains private to runner; Docker only mounts its socket child.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-ob-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  let clients = [];
  try {
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", name,
      "--mount", "type=bind,source=" + socket + ",target=/var/run/postgresql",
      "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", "POSTGRES_DB=" + db,
      "postgres:16"], 180000);
    await waitReady();

    const url = new URL("postgresql://postgres@localhost/" + db);
    url.searchParams.set("host", socket);
    url.searchParams.set("connection_limit", "2");
    url.searchParams.set("sslmode", "disable");
    // Prisma 5 supports unix socket directories via the host query parameter.
    // Explicit datasource overrides prevent accidentally reading an external URL.
    process.env.DATABASE_URL = url.href;
    const { PrismaClient } = require("@prisma/client");
    clients = [new PrismaClient({ datasources: { db: { url: url.href } } }),
      new PrismaClient({ datasources: { db: { url: url.href } } })];
    const [first, second] = clients;
    const identity = await first.$queryRawUnsafe("SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    assert.deepEqual(identity, [{ db, socket: true }], "Refusing non-fixture or TCP connection");

    const prismaCli = require.resolve("prisma/build/index.js");
    const diff = await exec(process.execPath, [prismaCli, "migrate", "diff",
      "--from-empty", "--to-schema-datamodel", schema, "--script"],
      { cwd: api, env: { ...process.env, DATABASE_URL: url.href }, timeout: 60000,
        maxBuffer: 4 * 1024 * 1024 });
    await sql("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;");
    await sql(selectFixtureDDL(diff.stdout));
    await sql(fs.readFileSync(path.join(api,
      "prisma/migrations/20261107_secure_idempotency_keys/migration.sql"), "utf8"));

    // Load actual TS service without booting the Nest application. All real
    // Prisma operations use the two explicit clients; Auth has no network.
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    const { OnboardingService } = require("../src/modules/onboarding/onboarding.service.ts");
    const provisioned = [];
    const deleted = [];
    const identities = new Map();
    const auth = { getClient: () => ({ auth: { admin: {
      async createUser(input) {
        const id = randomUUID();
        provisioned.push(id);
        const user = { id, email: input.email, is_anonymous: false, app_metadata: input.app_metadata };
        identities.set(id, user);
        return { data: { user }, error: null };
      },
      async getUserById(id) {
        return { data: { user: identities.get(id) ?? null }, error: null };
      },
      async deleteUser(id) {
        deleted.push(id);
        identities.delete(id);
        return { error: null };
      },
    } } }) };
    const a = new OnboardingService(first, auth);
    const b = new OnboardingService(second, auth);
    const request = {
      name: "Synthetic Contact", companyName: "Synthetic Company",
      email: "fixture@example.invalid", phone: "8095550101",
      password: "fixture-not-a-real-password", budget: 1,
      expectedScreens: 3, campaignMonths: 2, includeProduction: true,
      targetCity: "Santiago",
    };

    // A missing header must not create an uncorrelated Auth subject or
    // commercial rows, even for internal callers of the actual service.
    await assert.rejects(a.onboardAdvertiser(request), error => error.getStatus() === 400);
    assert.equal(provisioned.length, 0);
    assert.equal(deleted.length, 0);
    assert.equal(await first.advertiser.count(), 0);
    assert.equal(await first.campaign.count(), 0);
    assert.equal(await first.idempotencyKey.count(), 0);
    console.log("PASS required advertiser reservation rejects missing attempt before side effects");

    const attempt = randomUUID();
    // Distinct email ensures the loser cannot be rejected merely by the
    // advertiser email index; it must lose the real reservation race.
    const results = await Promise.allSettled([
      a.onboardAdvertiser(request, attempt),
      b.onboardAdvertiser({ ...request, email: "fixture2@example.invalid" }, attempt.toUpperCase()),
    ]);
    const success = results.filter(r => r.status === "fulfilled");
    const rejection = results.filter(r => r.status === "rejected");
    assert.equal(success.length, 1);
    assert.equal(rejection.length, 1);
    assert.equal(rejection[0].reason.getStatus(), 409);
    assert.match(rejection[0].reason.message, /solicitud ya fue iniciada/);
    assert.equal(provisioned.length, 1);
    assert.equal(await first.advertiser.count(), 1);
    assert.equal(await first.campaign.count(), 1);
    const campaign = await first.campaign.findUniqueOrThrow({ where: { id: success[0].value.campaignId } });
    assert.equal(campaign.budget, 17500);
    assert.equal(campaign.active, false);
    assert.equal(campaign.status, "PENDING_PAYMENT");
    const marker = await first.idempotencyKey.findUniqueOrThrow({ where: { key: storageKey(attempt) } });
    assert.equal(marker.isLocked, false);
    assert.deepEqual(JSON.parse(marker.response), {
      state: "COMMITTED", authUserId: provisioned[0],
      advertiserId: success[0].value.advertiserId, campaignId: campaign.id,
    });
    assert.equal(deleted.length, 0);
    console.log("PASS real Prisma services share one durable reservation, authoritative price and receipt");

    // Verify the shared response projection using the generated Prisma client
    // against the real synthetic advertiser, including a nested relation.
    const { advertiserSafeSelect } = require("../src/modules/advertisers/advertiser-safe-select.ts");
    const { AdvertisersService } = require("../src/modules/advertisers/advertisers.service.ts");
    const advertiserId = success[0].value.advertiserId;
    const credential = await first.advertiser.findUniqueOrThrow({
      where: { id: advertiserId }, select: { password: true },
    });
    assert.ok(typeof credential.password === "string" && credential.password.length > 0);
    const commercial = await first.advertiser.findUniqueOrThrow({
      where: { id: advertiserId }, select: advertiserSafeSelect,
    });
    assert.equal(Object.hasOwn(commercial, "password"), false);
    assert.equal(commercial.companyName, request.companyName);
    const nested = await first.campaign.findUniqueOrThrow({
      where: { id: campaign.id }, select: { advertiser: true, advertiserRef: { select: advertiserSafeSelect } },
    });
    assert.equal(typeof nested.advertiser, "string");
    assert.equal(Object.hasOwn(nested.advertiserRef, "password"), false);
    assert.deepEqual(nested.advertiserRef, commercial);
    const advertiserService = new AdvertisersService(first, {});
    const updated = await advertiserService.update(advertiserId, { companyName: request.companyName });
    assert.equal(Object.hasOwn(updated, "password"), false);
    assert.equal(updated.id, advertiserId);
    assert.ok((await first.advertiser.findUniqueOrThrow({ where: { id: advertiserId }, select: { password: true } })).password === credential.password);
    console.log("PASS real Prisma commercial projection excludes credentials from direct, nested and update responses");


    // Inject a real DB error AFTER campaign INSERT, during the optional video
    // write, using a temporary fixture constraint. No mocked transaction.
    await sql("ALTER TABLE videos ADD CONSTRAINT fixture_reject_video CHECK (title <> 'reject-fixture')");
    const failedAttempt = randomUUID();
    await assert.rejects(a.onboardAdvertiser({
      ...request, email: "rollback@example.invalid",
      fileMetadata: { name: "reject-fixture", size: 10, type: "video/mp4" },
    }, failedAttempt), error => error.getStatus() === 500);
    assert.equal(await first.advertiser.count(), 1);
    assert.equal(await first.campaign.count(), 1);
    assert.equal(await first.video.count(), 0);
    const locked = await first.idempotencyKey.findUniqueOrThrow({ where: { key: storageKey(failedAttempt) } });
    assert.equal(locked.isLocked, true);
    assert.deepEqual(JSON.parse(locked.response), {
      state: "AUTH_CREATED", authUserId: provisioned[1],
    });
    assert.equal(deleted.length, 0);
    assert.ok(identities.has(provisioned[1]));
    await assert.rejects(b.onboardAdvertiser({
      ...request, email: "rollback@example.invalid",
    }, failedAttempt), error => error.getStatus() === 409);
    assert.equal(provisioned.length, 2);
    console.log("PASS real Prisma rollback preserves durable identity and reservation without compensation");

    // Test the exact operator report against real receipts and a minimal
    // synthetic auth.users table. Do not connect to Supabase or inspect PII.
    await sql("CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_app_meta_data jsonb);");
    const reportSQL = fs.readFileSync(path.join(api,
      "../../docs/security/sql/advertiser-onboarding-reconciliation-readonly.sql"), "utf8");
    const report = async () => JSON.parse(await sql(reportSQL));
    let snapshot = await report();
    assert.deepEqual(snapshot, {
      sample_limit: 1000, sampled: 2, truncated: false,
      categories: { AUTH_LINK_MISSING: 1, AUTH_CREATED_LINK_MISSING: 1 },
    });
    await first.$executeRaw`INSERT INTO auth.users (id, email, raw_app_meta_data)
      SELECT ${provisioned[0]}::uuid, email, '{"role":"ADVERTISER"}'::jsonb
      FROM public.advertisers WHERE id = ${success[0].value.advertiserId}::uuid`;
    await first.$executeRaw`INSERT INTO auth.users (id, email, raw_app_meta_data)
      VALUES (${provisioned[1]}::uuid, 'rollback@example.invalid',
        ${JSON.stringify(identities.get(provisioned[1]).app_metadata)}::jsonb)`;
    snapshot = await report();
    assert.equal(snapshot.categories.RECENT_AUTH_CREATED_LINK_FOUND, 1);
    await first.$executeRaw`UPDATE public.idempotency_keys SET created_at = (now() AT TIME ZONE 'UTC') - interval '2 hours'
      WHERE key = ${storageKey(failedAttempt)}`;
    const reservationData = {
      driverId: namespace, path: "/onboarding/advertiser", method: "POST",
      requestHash: "fixture-sentinel", expiresAt: new Date(Date.now() + 86400000),
    };
    await first.idempotencyKey.createMany({ data: [
      { ...reservationData, key: storageKey(randomUUID()), isLocked: false, response: "{broken" },
      { ...reservationData, key: storageKey(randomUUID()), isLocked: false, response: JSON.stringify({
        state: "COMMITTED", authUserId: randomUUID(), advertiserId: randomUUID(), campaignId: randomUUID(),
      }) },
      { ...reservationData, key: storageKey(randomUUID()), isLocked: true, response: "unexpected" },
      { ...reservationData, key: storageKey(randomUUID()), path: "/unexpected", isLocked: true },
      { ...reservationData, key: storageKey(randomUUID()), driverId: "unrelated-actor", isLocked: true },
    ] });
    snapshot = await report();
    assert.deepEqual(snapshot, {
      sample_limit: 1000, sampled: 6, truncated: false, categories: {
        LINKS_CONSISTENT: 1, AGED_AUTH_CREATED_LINK_FOUND: 1, INVALID_COMMITTED_RECEIPT: 1,
        BUSINESS_LINK_MISSING: 1, LOCKED_WITH_UNEXPECTED_RECEIPT: 1, INVALID_PROTOCOL: 1,
      },
    });
    await first.$executeRaw`UPDATE auth.users SET raw_app_meta_data = '{"role":"DRIVER"}'::jsonb`;
    snapshot = await report();
    assert.equal(snapshot.categories.AUTH_LINK_MISMATCH, 1);
    assert.equal(snapshot.categories.AUTH_CREATED_LINK_MISMATCH, 1);
    assert.equal(snapshot.categories.LINKS_CONSISTENT, undefined);
    // Emulate Auth persisting a new identity and losing its response.
    // The actual service supplies the correlation to the synthetic provider.
    const lostAuthAttempt = randomUUID();
    const lostAuthId = randomUUID();
    let lostAuthCalls = 0;
    const lostAuth = new OnboardingService(second, { getClient: () => ({
      auth: { admin: {
        async createUser(input) {
          lostAuthCalls++;
          assert.equal(input.app_metadata.tad_onboarding_reservation, storageKey(lostAuthAttempt));
          await first.$executeRaw`INSERT INTO auth.users (id, email, raw_app_meta_data)
            VALUES (${lostAuthId}::uuid, ${input.email}, ${JSON.stringify(input.app_metadata)}::jsonb)`;
          throw new Error("fixture Auth response lost");
        },
        async deleteUser() {
          throw new Error("Unexpected compensation for unknown Auth outcome");
        },
      } },
    }) });
    const lostAuthRequest = { ...request, email: "lost-auth@example.invalid" };
    await assert.rejects(lostAuth.onboardAdvertiser(lostAuthRequest, lostAuthAttempt), /fixture Auth response lost/);
    await assert.rejects(lostAuth.onboardAdvertiser(lostAuthRequest, lostAuthAttempt), error => error.getStatus() === 409);
    assert.equal(lostAuthCalls, 1);
    assert.equal(await first.advertiser.count(), 1);
    assert.equal(await first.campaign.count(), 1);
    const lostAuthReservation = await first.idempotencyKey.findUniqueOrThrow({ where: { key: storageKey(lostAuthAttempt) } });
    assert.equal(lostAuthReservation.isLocked, true);
    assert.equal(lostAuthReservation.response, null);
    snapshot = await report();
    assert.equal(snapshot.categories.RECENT_LOCK_AUTH_LINK_FOUND, 1);
    await first.$executeRaw`UPDATE public.idempotency_keys SET created_at = (now() AT TIME ZONE 'UTC') - interval '2 hours'
      WHERE key = ${storageKey(lostAuthAttempt)}`;
    snapshot = await report();
    assert.equal(snapshot.categories.AGED_LOCK_AUTH_LINK_FOUND, 1);
    await first.$executeRaw`INSERT INTO auth.users (id, email, raw_app_meta_data)
      SELECT ${randomUUID()}::uuid, 'duplicate-auth@example.invalid', raw_app_meta_data
      FROM auth.users WHERE id = ${lostAuthId}::uuid`;
    snapshot = await report();
    assert.equal(snapshot.categories.LOCKED_AUTH_LINK_AMBIGUOUS, 1);
    assert.equal(snapshot.sampled, 7);
    console.log("PASS Auth acknowledgement-loss correlation and ambiguous matches remain locked");

    // Bulk fixture rows prove the cap is not a claim of full coverage.
    await first.idempotencyKey.createMany({ data: Array.from({ length: 1001 }, () => ({
      ...reservationData, key: storageKey(randomUUID()), isLocked: true,
    })) });
    snapshot = await report();
    assert.equal(snapshot.sampled, 1000);
    assert.equal(snapshot.truncated, true);
    assert.equal(Object.values(snapshot.categories).reduce((sum, n) => sum + n, 0), 1000);
    assert.equal(await first.idempotencyKey.count(), 1009);
    console.log("PASS bounded read-only reconciliation report: missing links, malformed receipts, aged locks, scope and overflow");

    // Use a real committed receipt from OnboardingService. The independent
    // authority is a disposable reviewed-link registry, not a live backfill.
    const { resolveFinancialAdvertiserLink } = require("../src/modules/auth/financial-advertiser-link.ts");
    const { createReviewedLinkTable, installIdentityGenerations, createAdvertiserAuthority } = require("./financial-advertiser-authority-fixture.cjs");
    const { FinancialOwnerIdentityAdapter } = require("../src/modules/auth/financial-owner-identity.adapter.ts");
    await createReviewedLinkTable(sql);
    const subject = provisioned[0], correlation = storageKey(attempt);
    const expected = { authUserId: subject, entityId: advertiserId, correlation };
    const denied = { kind: "denied" };
    const linked = { kind: "advertiser-committed-link", ...expected };
    const { resolve, lockSources } = createAdvertiserAuthority(expected, campaign.id, resolveFinancialAdvertiserLink);
    assert.deepEqual(await resolve(second), denied);
    await first.$executeRaw`
      INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
      VALUES (${subject}::uuid, ${advertiserId}::uuid, ${correlation})
    `;
    assert.deepEqual(await resolve(second), linked);
    for (const input of [
      { ...expected, authUserId: randomUUID() },
      { ...expected, entityId: randomUUID() },
      { ...expected, correlation: storageKey(randomUUID()) },
      { ...expected, correlation: undefined },
      { ...expected, correlation: "x".repeat(64) },
    ]) assert.deepEqual(await resolve(second, input), denied);
    assert.deepEqual(await resolveFinancialAdvertiserLink(second, {
      readUniqueLink: async () => { throw new Error("fixture authority unavailable"); },
    }, subject, advertiserId, correlation), { kind: "unavailable" });

    // The independent authority must provide the reviewed v2 binding.
    // A syntactically valid HMAC in a receipt alone is not authorization.
    const reviewedHash = "v2:fixture-key:" + "a".repeat(64);
    const otherHash = "v2:fixture-key:" + "b".repeat(64);
    await assert.rejects(first.$transaction(async tx => {
      const resolveReviewed = (hash, originalCampaignId = campaign.id) => resolveFinancialAdvertiserLink(tx, {
        async readUniqueLink(link) {
          const rows = await tx.$queryRaw`
            SELECT auth_user_id AS "authUserId", advertiser_id AS "entityId", correlation
            FROM fixture_advertiser_links
            WHERE auth_user_id = ${link.authUserId}::uuid
               OR advertiser_id = ${link.entityId}::uuid OR correlation = ${link.correlation}
            LIMIT 2
          `;
          return rows.length === 1 ? { ...rows[0], reviewedRequestHash: hash, originalCampaignId } : null;
        },
      }, subject, advertiserId, correlation);
      // A v2-reviewed identity cannot silently fall back to the v1 sentinel.
      assert.deepEqual(await resolveReviewed(reviewedHash), denied);
      await tx.idempotencyKey.update({where:{key:correlation},data:{requestHash:reviewedHash}});
      assert.deepEqual(await resolve(tx), denied);
      assert.deepEqual(await resolveReviewed(reviewedHash), linked);
      assert.deepEqual(await resolveReviewed(otherHash), denied);
      assert.deepEqual(await resolveReviewed(reviewedHash, null), denied);
      assert.deepEqual(await resolveReviewed(reviewedHash, randomUUID()), denied);
      for (const hash of ["v2:fixture-key:bad", "v2:FIXTURE:"+"a".repeat(64), null, "a".repeat(64)]) {
        assert.deepEqual(await resolveReviewed(hash), denied);
      }
      for (const data of [
        {isLocked:true},
        {response:JSON.stringify({state:"AUTH_CREATED",authUserId:subject})},
        {responseHeaders:"unexpected"},
        {requestHash:otherHash},
        {response:JSON.stringify({...JSON.parse(marker.response),campaignId:randomUUID()})},
      ]) {
        await tx.idempotencyKey.update({where:{key:correlation},data});
        assert.deepEqual(await resolveReviewed(reviewedHash), denied);
        await tx.idempotencyKey.update({where:{key:correlation},data:{
          isLocked:false,response:marker.response,responseHeaders:null,requestHash:reviewedHash}});
      }
      assert.deepEqual(await resolveReviewed(reviewedHash), linked);
      assert.deepEqual(await resolve(second), linked);
      throw new Error("FIXTURE_VERSIONED_RECEIPT_ROLLBACK");
    }), /FIXTURE_VERSIONED_RECEIPT_ROLLBACK/);
    assert.deepEqual(await resolve(second), linked);
    console.log("PASS versioned financial receipt requires independent exact reviewed hash and rejects downgrade or incomplete evidence");

    // Same-role claims and a second plausible receipt cannot establish a new
    // reviewed association. All three columns independently enforce uniqueness.
    const other = await first.advertiser.create({ data: {
      companyName: "Synthetic alternate advertiser", contactName: "Fixture",
      email: "financial-link-other@example.invalid",
    } });
    const otherAuth = randomUUID(), otherKey = storageKey(randomUUID());
    await first.idempotencyKey.create({ data: {
      ...reservationData, key: otherKey, requestHash: marker.requestHash,
      isLocked: false, response: JSON.stringify({
        state: "COMMITTED", authUserId: otherAuth,
        advertiserId: advertiserId, campaignId: campaign.id,
      }),
    } });
    await assert.rejects(second.$executeRaw`
      INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
      VALUES (${otherAuth}::uuid, ${advertiserId}::uuid, ${otherKey})
    `, error => error.code === "P2010" && error.meta?.code === "23505");
    await assert.rejects(second.$executeRaw`
      INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
      VALUES (${subject}::uuid, ${other.id}::uuid, ${otherKey})
    `, error => error.code === "P2010" && error.meta?.code === "23505");
    await assert.rejects(second.$executeRaw`
      INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
      VALUES (${otherAuth}::uuid, ${other.id}::uuid, ${correlation})
    `, error => error.code === "P2010" && error.meta?.code === "23505");
    assert.deepEqual(await resolve(second, {
      authUserId: otherAuth, entityId: advertiserId, correlation: otherKey,
    }), denied);
    assert.deepEqual(await resolve(second), linked);

    // Exact committed receipt and associated campaign must still agree.
    for (const data of [
      { isLocked: true },
      { requestHash: "wrong-protocol" },
      { path: "/other" },
      { driverId: "other-namespace" },
      { method: "GET" },
      { response: null },
      { response: "{broken" },
      { response: " ".repeat(4097) },
      { response: JSON.stringify({ ...JSON.parse(marker.response), state: "PENDING" }) },
      { response: JSON.stringify({ ...JSON.parse(marker.response), authUserId: otherAuth }) },
      { response: JSON.stringify({ ...JSON.parse(marker.response), advertiserId: other.id }) },
      { response: JSON.stringify({ ...JSON.parse(marker.response), campaignId: randomUUID() }) },
    ]) {
      await assert.rejects(first.$transaction(async tx => {
        await tx.idempotencyKey.update({ where: { key: correlation }, data });
        assert.deepEqual(await resolve(tx), denied);
        assert.deepEqual(await resolve(second), linked);
        throw new Error("FIXTURE_ADVERTISER_LINK_ROLLBACK");
      }), /FIXTURE_ADVERTISER_LINK_ROLLBACK/);
      assert.deepEqual(await resolve(second), linked);
    }
    await assert.rejects(first.$transaction(async tx => {
      await tx.campaign.update({ where: { id: campaign.id }, data: { advertiserId: other.id } });
      assert.deepEqual(await resolve(tx), denied);
      assert.deepEqual(await resolve(second), linked);
      throw new Error("FIXTURE_ADVERTISER_LINK_ROLLBACK");
    }), /FIXTURE_ADVERTISER_LINK_ROLLBACK/);

    // Compose the real resolver with the existing disabled identity adapter.
    // Fresh Auth and session entitlement remain synthetic fixture ports.
    const sessionId = randomUUID();
    const requestIdentity = {
      headers: { authorization: "Bearer fixture.header.signature" },
      rawHeaders: ["Authorization", "Bearer fixture.header.signature"],
      user: { id: subject, role: "ADVERTISER", entityId: advertiserId },
      supabaseSessionVerified: true,
    };
    const adapter = new FinancialOwnerIdentityAdapter({
      decode: () => ({ sub: subject, session_id: sessionId, role: "authenticated",
        aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 }),
      getFreshUser: async () => ({ kind: "verified", user: {
        id: subject, is_anonymous: false, app_metadata: {
          role: "ADVERTISER", entityId: advertiserId, tad_onboarding_reservation: correlation,
        },
      } }),
      resolveAuthority: async (identity, freshCorrelation) => {
        const link = await resolve(second, { authUserId: identity.authUserId,
          entityId: identity.entityId, correlation: freshCorrelation });
        if (link.kind !== "advertiser-committed-link") return link;
        return { kind: "verified", link, accessActive: true,
          session: { authUserId: subject, sessionId, active: true } };
      },
    });
    assert.deepEqual(await adapter.verify(requestIdentity, false), {
      kind: "identity-verified", authUserId: subject, sessionId, role: "ADVERTISER", entityId: advertiserId,
    });
    await first.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: true } });
    assert.deepEqual(await adapter.verify(requestIdentity, false), { kind: "denied", status: 403 });
    await first.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: false } });
    await first.$executeRaw`DELETE FROM fixture_advertiser_links WHERE auth_user_id = ${subject}::uuid`;
    assert.deepEqual(await adapter.verify(requestIdentity, false), { kind: "denied", status: 403 });
    assert.equal(await first.campaign.count(), 1);
    assert.equal(await first.advertiser.count(), 2);
    assert.equal(await first.idempotencyKey.count(), 1010);
    assert.deepEqual(JSON.parse((await first.idempotencyKey.findUniqueOrThrow({
      where: { key: correlation },
    })).response), JSON.parse(marker.response));
    console.log("PASS fixture financial advertiser link: committed provenance, unique reviewed association and stale identity denial");

    // Disposable-only generation fence for the three authoritative sources.
    // No production lifecycle or retention rule is implied by these triggers.
    await first.$executeRaw`
      INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
      VALUES (${subject}::uuid, ${advertiserId}::uuid, ${correlation})
    `;
    await installIdentityGenerations(sql);
    await sql(`CREATE TABLE fixture_advertiser_session (
      session_id uuid PRIMARY KEY, auth_user_id uuid NOT NULL,
      advertiser_id uuid NOT NULL REFERENCES advertisers(id),
      correlation text NOT NULL, campaign_id uuid NOT NULL,
      link_generation bigint NOT NULL, receipt_generation bigint NOT NULL, campaign_generation bigint NOT NULL
    )`);
    await sql(`CREATE FUNCTION fixture_advertiser_session_immutable()
      RETURNS trigger LANGUAGE plpgsql AS $advertiser_session$
      BEGIN RAISE EXCEPTION 'FIXTURE_ADVERTISER_SESSION_IMMUTABLE'; END;
      $advertiser_session$`);
    await sql(`CREATE TRIGGER fixture_advertiser_session_guard BEFORE UPDATE OR DELETE ON fixture_advertiser_session
      FOR EACH ROW EXECUTE FUNCTION fixture_advertiser_session_immutable()`);
    // This is a synthetic transactional decision probe, not a payment writer.
    await sql(`CREATE TABLE fixture_advertiser_decisions (
      operation_id uuid PRIMARY KEY, advertiser_id uuid NOT NULL, committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);

    const transaction = (client, body) => client.$transaction(body,
      { isolationLevel: "ReadCommitted" });
    async function enroll(client) {
      return transaction(client, async tx => {
        const g = await lockSources(tx), id = randomUUID();
        await tx.$executeRaw`
          INSERT INTO fixture_advertiser_session
            (session_id, auth_user_id, advertiser_id, correlation, campaign_id, link_generation, receipt_generation, campaign_generation)
          VALUES (${id}::uuid, ${subject}::uuid, ${advertiserId}::uuid, ${correlation}, ${campaign.id}::uuid,
            ${g.link}::bigint, ${g.receipt}::bigint, ${g.campaign}::bigint)
        `;
        return id;
      });
    }

    async function decide(client, id, op, hooks = {}, fail = false) {
      return transaction(client, async tx => {
        const [session] = await tx.$queryRaw`
          SELECT * FROM fixture_advertiser_session
          WHERE session_id = ${id}::uuid AND auth_user_id = ${subject}::uuid
            AND advertiser_id = ${advertiserId}::uuid AND correlation = ${correlation}
            AND campaign_id = ${campaign.id}::uuid FOR SHARE
        `;
        if (!session) throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
        if (hooks.before) await hooks.before(tx);
        const g = await lockSources(tx);
        const check = current => {
          if (session.link_generation !== current.link || session.receipt_generation !== current.receipt ||
              session.campaign_generation !== current.campaign)
            throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
        };
        check(g);
        if (hooks.after) await hooks.after(tx);
        const inserted = await tx.$executeRaw`
          INSERT INTO fixture_advertiser_decisions (operation_id, advertiser_id)
          VALUES (${op}::uuid, ${advertiserId}::uuid) ON CONFLICT DO NOTHING
        `;
        const [row] = await tx.$queryRaw`
          SELECT advertiser_id, committed_at FROM fixture_advertiser_decisions WHERE operation_id = ${op}::uuid
        `;
        if (!row || row.advertiser_id !== advertiserId) throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
        check(await lockSources(tx));
        if (fail) throw new Error("FIXTURE_ADVERTISER_DECISION_ROLLBACK");
        return { replay: inserted === 0, committedAt: row.committed_at };
      });
    }

    async function race(holder, waiter) {
      let enter, release, attempt;
      const entered = new Promise(r => { enter = r; });
      const resume = new Promise(r => { release = r; });
      const attempting = new Promise(r => { attempt = r; });
      const pid = async tx => (await tx.$queryRaw`SELECT pg_backend_pid() AS pid`)[0].pid;
      const settle = p => Promise.allSettled([p]).then(([v]) => v);
      const h = settle(holder({ async after(tx) { enter(await pid(tx)); await resume; } }));
      let w;
      try {
        const hp = await Promise.race([entered, h.then(v => { throw new Error("FIXTURE_HOLDER_EXITED", { cause: v.reason }); })]);
        w = settle(waiter({ async before(tx) { attempt(await pid(tx)); } }));
        const wp = await Promise.race([attempting, w.then(v => { throw new Error("FIXTURE_WAITER_EXITED", { cause: v.reason }); })]);
        assert.notEqual(hp, wp);
        const deadline = Date.now() + 2500;
        let observed = false;
        do {
          observed = await sql("SELECT " + hp + " = ANY(pg_blocking_pids(" + wp + "))") === "t";
          if (observed) break;
          await delay(30);
        } while (Date.now() < deadline);
        assert.ok(observed, "FIXTURE_ADVERTISER_ROW_WAIT_NOT_OBSERVED");
      } finally { release(); await h; if (w) await w; }
      return [await h, await w];
    }

    async function changeSource(tx, source, restore = true) {
      if (source === "link") {
        await tx.$executeRaw`
          UPDATE fixture_advertiser_links SET auth_user_id = ${otherAuth}::uuid WHERE advertiser_id = ${advertiserId}::uuid
        `;
        if (restore) await tx.$executeRaw`
          UPDATE fixture_advertiser_links SET auth_user_id = ${subject}::uuid WHERE advertiser_id = ${advertiserId}::uuid
        `;
      } else if (source === "receipt") {
        await tx.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: true } });
        if (restore) await tx.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: false } });
      } else {
        await tx.campaign.update({ where: { id: campaign.id }, data: { advertiserId: other.id } });
        if (restore) await tx.campaign.update({ where: { id: campaign.id }, data: { advertiserId } });
      }
    }

    // All three sources undergo an ABA in a single transaction. Real locks
    // prove both orders; old sessions cannot authorize even historical replay.
    let decisionCount = 0;
    for (const source of ["link", "receipt", "campaign"]) {
      for (const writerFirst of [true, false]) {
        const session = await enroll(first), op = randomUUID();
        const write = hooks => transaction(first, async tx => {
          if (hooks.before) await hooks.before(tx);
          await changeSource(tx, source);
          if (hooks.after) await hooks.after(tx);
        });
        const operation = hooks => decide(second, session, op, hooks);
        const [h, w] = await (writerFirst ? race(write, operation) : race(operation, write));
        const [writer, result] = writerFirst ? [h, w] : [w, h];
        assert.equal(writer.status, "fulfilled");
        if (writerFirst) {
          assert.equal(result.status, "rejected");
          assert.equal(result.reason.message, "FIXTURE_ADVERTISER_AUTHORITY_DENIED");
        } else {
          assert.equal(result.status, "fulfilled");
          assert.equal(result.value.replay, false);
          decisionCount++;
        }
        assert.deepEqual(await resolve(second), linked);
        await assert.rejects(decide(second, session, op), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
        const current = await enroll(first);
        if (writerFirst) {
          const rows = await second.$queryRaw`SELECT operation_id FROM fixture_advertiser_decisions WHERE operation_id = ${op}::uuid`;
          assert.equal(rows.length, 0);
        } else {
          assert.deepEqual(await decide(second, current, op), { replay: true, committedAt: result.value.committedAt });
        }
      }
      // A rolled-back ABA must not invalidate the session.
      const session = await enroll(first);
      await assert.rejects(transaction(first, async tx => {
        await changeSource(tx, source);
        throw new Error("FIXTURE_ADVERTISER_SOURCE_ROLLBACK");
      }), /FIXTURE_ADVERTISER_SOURCE_ROLLBACK/);
      await assert.rejects(decide(second, session, randomUUID(), {}, true), /FIXTURE_ADVERTISER_DECISION_ROLLBACK/);
      const result = await decide(second, session, randomUUID());
      assert.equal(result.replay, false);
      decisionCount++;
      // A committed inconsistent source denies even trusted enrollment.
      await transaction(first, tx => changeSource(tx, source, false));
      await assert.rejects(enroll(second), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
      if (source === "link") await first.$executeRaw`
        UPDATE fixture_advertiser_links SET auth_user_id = ${subject}::uuid WHERE advertiser_id = ${advertiserId}::uuid
      `;
      else if (source === "receipt") await first.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: false } });
      else await first.campaign.update({ where: { id: campaign.id }, data: { advertiserId } });
      await assert.rejects(decide(second, session, randomUUID()), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
    }
    const stable = await enroll(first);
    await first.advertiser.update({ where: { id: advertiserId }, data: { companyName: "Fixture identity unchanged" } });
    await first.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: false } });
    await first.campaign.update({ where: { id: campaign.id }, data: { advertiserId } });
    assert.equal((await decide(second, stable, randomUUID())).replay, false);
    decisionCount++;
    await assert.rejects(second.$executeRaw`
      UPDATE fixture_advertiser_links SET fixture_identity_generation = fixture_identity_generation + 1
      WHERE advertiser_id = ${advertiserId}::uuid
    `, /FIXTURE_ADVERTISER_GENERATION_IMMUTABLE/);
    await assert.rejects(second.$executeRaw`
      UPDATE fixture_advertiser_session SET link_generation = link_generation + 1 WHERE session_id = ${stable}::uuid
    `, /FIXTURE_ADVERTISER_SESSION_IMMUTABLE/);
    assert.equal(await sql("SELECT count(*) FROM fixture_advertiser_decisions"), String(decisionCount));
    assert.equal(decisionCount, 7);
    assert.equal(await first.campaign.count(), 1);
    assert.equal(await first.advertiser.count(), 2);
    assert.equal(await first.idempotencyKey.count(), 1010);
    assert.deepEqual(JSON.parse((await first.idempotencyKey.findUniqueOrThrow({ where: { key: correlation } })).response), JSON.parse(marker.response));
    console.log("PASS fixture advertiser transactional identity: three source ABA races, rollback and fresh-session replay");

    // Independently observed provider evidence must match the created subject
    // before any commercial transaction. Preserve the reserved attempt.
    const proofAttempt = randomUUID();
    const proofSubject = randomUUID();
    let proofCalls = 0, proofDeletes = 0, proofUser;
    const beforeProof = await first.advertiser.count();
    const beforeProofCampaigns = await first.campaign.count();
    const proofService = new OnboardingService(first, { getClient: () => ({
      auth: { admin: {
        async createUser(input) {
          proofCalls++;
          proofUser = { id: proofSubject, email: input.email, is_anonymous: false, app_metadata: input.app_metadata };
          return { data: { user: proofUser }, error: null };
        },
        async getUserById(id) {
          assert.equal(id, proofSubject);
          return { data: { user: { ...proofUser, app_metadata: { ...proofUser.app_metadata, role: "ADMIN" } } }, error: null };
        },
        async deleteUser() { proofDeletes++; return { error: null }; },
      } },
    }) });
    const proofRequest = { ...request, email: "proof-" + randomUUID() + "@example.invalid" };
    await assert.rejects(proofService.onboardAdvertiser(proofRequest, proofAttempt), error => error.getStatus() === 409);
    assert.equal(await first.advertiser.count(), beforeProof);
    assert.equal(await first.campaign.count(), beforeProofCampaigns);
    const proofReceipt = await second.idempotencyKey.findUniqueOrThrow({ where: { key: storageKey(proofAttempt) } });
    assert.equal(proofReceipt.isLocked, true);
    assert.equal(proofReceipt.response, null);
    await assert.rejects(proofService.onboardAdvertiser(proofRequest, proofAttempt), error => error.getStatus() === 409);
    assert.equal(proofCalls, 1);
    assert.equal(proofDeletes, 0);
    console.log("PASS incompatible fresh provider proof preserves reservation without commercial side effects");

    // Simulate an acknowledged provider subject but a failed durable write.
    // The real database rejects only the AUTH_CREATED transition for this attempt.
    const rejectedEvidenceAttempt = randomUUID();
    const rejectedEvidenceKey = storageKey(rejectedEvidenceAttempt);
    await sql("CREATE FUNCTION public.fixture_reject_auth_created() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.\"key\" = '"+rejectedEvidenceKey+"' AND NEW.response IS NOT NULL THEN RAISE EXCEPTION 'fixture evidence fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER fixture_reject_auth_created BEFORE UPDATE ON public.idempotency_keys FOR EACH ROW EXECUTE FUNCTION public.fixture_reject_auth_created();");
    const beforeEvidence = provisioned.length;
    try {
      await assert.rejects(a.onboardAdvertiser({
        ...request, email: "evidence-fault@example.invalid",
      }, rejectedEvidenceAttempt), error => error.getStatus() === 409);
      const row = await second.idempotencyKey.findUniqueOrThrow({where:{key:rejectedEvidenceKey}});
      assert.equal(row.isLocked,true);
      assert.equal(row.response,null);
      assert.equal(await first.advertiser.count(),beforeProof);
      assert.equal(await first.campaign.count(),beforeProofCampaigns);
      assert.equal(provisioned.length,beforeEvidence+1);
      assert.equal(deleted.length,0);
      await assert.rejects(b.onboardAdvertiser({
        ...request, email: "evidence-fault@example.invalid",
      }, rejectedEvidenceAttempt), error => error.getStatus() === 409);
      assert.equal(provisioned.length,beforeEvidence+1);
    } finally {
      await sql("DROP TRIGGER fixture_reject_auth_created ON public.idempotency_keys; DROP FUNCTION public.fixture_reject_auth_created()");
    }

    // A lost acknowledgement after an actual committed AUTH_CREATED write
    // must stop this invocation, while preserving the exact recoverable subject.
    const ackAttempt = randomUUID();
    const ackKey = storageKey(ackAttempt);
    const beforeAck = provisioned.length;
    let transactionCalls = 0;
    const lostEvidenceDb = {
      advertiser:first.advertiser, driver:first.driver,
      idempotencyKey:{
        create:args=>first.idempotencyKey.create(args),
        updateMany:async args=>{
          const result=await first.idempotencyKey.updateMany(args);
          assert.equal(result.count,1);
          throw new Error("fixture evidence acknowledgement lost");
        },
      },
      $transaction:async()=>{transactionCalls++;throw new Error("unexpected commercial transaction");},
    };
    const lostEvidence = new OnboardingService(lostEvidenceDb,auth);
    await assert.rejects(lostEvidence.onboardAdvertiser({
      ...request,email:"evidence-ack@example.invalid",
    },ackAttempt),error=>error.getStatus()===409);
    const ackRow=await second.idempotencyKey.findUniqueOrThrow({where:{key:ackKey}});
    assert.equal(ackRow.isLocked,true);
    assert.deepEqual(JSON.parse(ackRow.response),{state:"AUTH_CREATED",authUserId:provisioned[beforeAck]});
    assert.equal(transactionCalls,0);
    assert.equal(await first.advertiser.count(),beforeProof);
    assert.equal(await first.campaign.count(),beforeProofCampaigns);
    assert.equal(deleted.length,0);
    console.log("PASS durable advertiser evidence write failure and lost acknowledgement preserve recovery without commercial rows");

    // Exercise the actual CampaignService and generated extended unique
    // predicate against PostgreSQL. Fake only the device assignment effect.
    const { CampaignService } = require("../src/modules/campaign/campaign.service.ts");
    const campaignService = new CampaignService(first, {}, {}, {});
    let assignmentCalls = 0;
    campaignService.assignCampaignToDevices = async () => { assignmentCalls++; };
    const ownedBefore = await first.campaign.findUniqueOrThrow({where:{id:campaign.id}});
    const originalReceipt = await first.idempotencyKey.findUniqueOrThrow({where:{key:marker.key}});
    const foreign = await first.advertiser.create({data:{
      email:randomUUID()+"@example.invalid",companyName:"Foreign fixture",contactName:"Fixture",
    }});
    await assert.rejects(campaignService.updateCampaign(campaign.id,{
      advertiser_id:foreign.id,name:"Unexpected transfer",budget:1,target_devices:[],
    }),error=>error.getStatus()===409);
    assert.deepEqual(await second.campaign.findUniqueOrThrow({where:{id:campaign.id}}),ownedBefore);
    assert.equal(assignmentCalls,0);

    // A legitimate edit with an echoed owner remains compatible.
    const edited = await campaignService.updateCampaign(campaign.id,{
      advertiser_id:advertiserId,name:"Updated fixture",target_devices:[],
    });
    assert.equal(edited.advertiserId,advertiserId);
    assert.equal(edited.name,"Updated fixture");
    assert.equal(assignmentCalls,1);

    // A legacy unowned campaign is not silently adopted.
    const orphan = await first.campaign.create({data:{
      name:"Orphan fixture",advertiser:"Unlinked fixture",active:false,status:"PENDING_PAYMENT",
      startDate:new Date(),endDate:new Date(Date.now()+60000),
    }});
    await assert.rejects(campaignService.updateCampaign(orphan.id,{
      advertiser_id:advertiserId,name:"Unexpected adoption",target_devices:[],
    }),error=>error.getStatus()===409);
    assert.deepEqual(await second.campaign.findUniqueOrThrow({where:{id:orphan.id}}),orphan);
    assert.equal(assignmentCalls,1);
    assert.deepEqual(await second.idempotencyKey.findUniqueOrThrow({where:{key:marker.key}}),originalReceipt);
    console.log("PASS campaign owner write precondition rejects transfer/adoption and preserves original receipt");

    // Build an actual disposable MV snapshot before changing lifecycle state.
    // Device identity is synthetic; all campaign/media queries use real Prisma.
    const { SyncService } = require("../src/modules/sync/sync.service.ts");
    const { BUSINESS_RULES } = require("../src/common/constants/business-rules.ts");
    const clock = Date.now();
    const activeRows = [];
    for (const label of ["eligible", "paused", "unapproved", "future", "expired"]) {
      const row = await first.campaign.create({data:{
        name:"Sync fixture "+label,advertiser:"Fixture",advertiserId,
        status:"ACTIVE",active:true,targetAll:true,
        startDate:new Date(clock-3600000),endDate:new Date(clock+3600000),
      }});
      await first.video.create({data:{campaignId:row.id,title:label,
        url:"https://media.example.invalid/"+label+".mp4",duration:30,hashMd5:label}});
      activeRows.push(row);
    }
    await sql("CREATE MATERIALIZED VIEW public.mv_active_campaigns AS SELECT id AS campaign_id, active, start_date, end_date, target_all, target_city, target_cities, '[]'::jsonb AS assigned_device_uuids, '[]'::jsonb AS assigned_hw_ids, '[]'::jsonb AS assigned_driver_ids FROM public.campaigns WHERE status = 'ACTIVE' AND active = true");
    assert.equal(await sql("SELECT count(*) FROM public.mv_active_campaigns"),"5");
    for (const [index,data] of [
      [1,{active:false}],
      [2,{status:"PENDING_PAYMENT"}],
      [3,{startDate:new Date(clock+1800000)}],
      [4,{endDate:new Date(clock-1800000)}],
    ]) await first.campaign.update({where:{id:activeRows[index].id},data});
    assert.equal(await sql("SELECT count(*) FROM public.mv_active_campaigns"),"5");
    const deviceFixture={id:randomUUID(),deviceId:"TAD-SYNC-FIXTURE",city:"Santiago",
      status:BUSINESS_RULES.STATUS.DEVICE.ACTIVE,driverId:"fixture-driver",
      driver:{id:"fixture-driver",status:BUSINESS_RULES.STATUS.DRIVER.ACTIVE,
        subscriptionPaid:true,subscriptionEnd:new Date(clock+3600000)}};
    const syncDb={device:{findFirst:async()=>deviceFixture,findUnique:async()=>deviceFixture},
      campaign:second.campaign,$queryRaw:second.$queryRaw.bind(second)};
    const legacyReader=new CampaignService(syncDb,{},{},{});
    const manifestReader=Object.create(SyncService.prototype);
    Object.assign(manifestReader,{prisma:syncDb,notifications:{},JWT_SECRET:"fixture-only-signing-material",
      logger:{log(){},warn(){},error(){}}});
    const legacySync=await legacyReader.getActiveSyncVideos(deviceFixture.deviceId);
    const currentManifest=await manifestReader.getDeviceManifest(deviceFixture.deviceId);
    assert.deepEqual(legacySync.media_assets.map(x=>x.campaignId),[activeRows[0].id]);
    assert.deepEqual(currentManifest.playlist.map(x=>x.campaignId),[activeRows[0].id]);
    await first.campaign.update({where:{id:activeRows[0].id},data:{active:false}});
    assert.equal(await sql("SELECT count(*) FROM public.mv_active_campaigns"),"5");
    assert.deepEqual(await legacyReader.getActiveSyncVideos(deviceFixture.deviceId),
      {version:0,sync_hash:"empty",media_assets:[]});
    const emptyManifest=await manifestReader.getDeviceManifest(deviceFixture.deviceId);
    assert.equal(emptyManifest.count,0);
    assert.deepEqual(emptyManifest.playlist,[]);
    assert.equal(typeof emptyManifest.licenseToken,"string");
    assert.notEqual(emptyManifest.etag,currentManifest.etag);
    assert.equal(await first.video.count({where:{campaignId:{in:activeRows.map(x=>x.id)}}}),5);
    assert.deepEqual(await second.idempotencyKey.findUniqueOrThrow({where:{key:marker.key}}),originalReceipt);
    console.log("PASS stale materialized view cannot publish suspended unpaid or out-of-window campaigns; empty manifest retains license and history");





  } finally {
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    // PostgreSQL must shut down cleanly to unlink its own Unix socket and lock
    // file. SIGKILL (docker rm -f) can leave those entries in the bind mount,
    // whose permissions are managed by the postgres container user.
    try {
      await docker(["stop", "--time", "10", name], 20000);
    } catch (error) {
      if (!error.stderr?.includes("No such container")) {
        // Contain a failed shutdown, but do not report a passing test.
        await docker(["rm", "-f", name]);
        throw error;
      }
    }
    // An empty mounted directory can be removed through its writable parent
    // regardless of container UID. Do not recursively traverse a Unix socket.
    fs.rmdirSync(socket);
    fs.rmdirSync(directory);
    for (const result of disconnected) {
      if (result.status === "rejected") throw result.reason;
    }
  }
  // Success includes cleanup, not just the database assertions.
  console.log("TAD_ADVERTISER_PRISMA_INTEGRATION_PASS");
}

if (process.platform !== "linux" || process.argv.length !== 3 || process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_ADVERTISER_PRISMA_INTEGRATION_FAIL:", error.message);
    process.exitCode = 1;
  });
}
