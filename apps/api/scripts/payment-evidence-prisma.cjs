"use strict";

// Real PaymentEvidenceService with two Prisma clients in a disposable database.
// Never connect to an ambient DATABASE_URL or an external database.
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
const db = "tad_payment_prisma_fixture";
const name = "tad-payment-prisma-" + randomUUID();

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
  const statements = full.split(";").map(part =>
    part.split("\n").filter(line => !line.trim().startsWith("--")).join("\n").trim()
  ).filter(Boolean);
  const tables = ["drivers", "advertisers", "leads", "payment_intents", "payment_evidence",
    "payment_verifications", "referral_attributions", "commissions", "human_review_tasks", "campaigns", "videos"];
  const selected = [];
  const enumDDL = statements.filter(s => s.startsWith('CREATE TYPE "SystemStatus" AS ENUM'));
  assert.equal(enumDDL.length, 1, "Missing generated SystemStatus");
  selected.push(enumDDL[0]);
  for (const table of tables) {
    const matches = statements.filter(s => s.startsWith('CREATE TABLE "' + table + '" ('));
    assert.equal(matches.length, 1, "Missing generated table " + table);
    selected.push(matches[0]);
  }
  for (const statement of statements) {
    const index = statement.match(/^CREATE (?:UNIQUE )?INDEX "[^"]+" ON "([^"]+)"/);
    if (index && tables.includes(index[1])) selected.push(statement);
    const fk = statement.match(/^ALTER TABLE "([^"]+)" ADD CONSTRAINT .* REFERENCES "([^"]+)"/);
    if (fk && tables.includes(fk[1]) && tables.includes(fk[2])) selected.push(statement);
  }
  for (const [table, column] of [["payment_evidence", "payment_intent_id"],
    ["payment_verifications", "payment_intent_id"], ["referral_attributions", "lead_id"],
    ["commissions", "reference"]]) {
    assert.ok(selected.some(s => s.startsWith("CREATE UNIQUE INDEX") &&
      s.includes(' ON "' + table + '"("' + column + '")')),
    "Missing generated unique constraint: " + table + "." + column);
  }
  return selected.join(";\n") + ";";
}

// Gate the initial read on both clients. All reads/writes and transactions
// still go through generated Prisma; only their starting order is controlled.
function pairedServices(Service, first, second) {
  let arrived = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  return [first, second].map(client => new Service({
    paymentEvidence: {
      async findUnique(args) {
        const row = await client.paymentEvidence.findUnique(args);
        if (++arrived === 2) release();
        await barrier;
        return row;
      },
    },
    $transaction: client.$transaction.bind(client),
  }, {}));
}

// Write only fixed stage names and public runtime versions synchronously so
// the last marker can survive an abrupt native process exit (see #707).
function stage(label) {
  fs.writeSync(2, "TAD_PAYMENT_STAGE " + label + "\n");
}

async function verify() {
  stage("runtime node=" + process.version + " platform=" + process.platform + " arch=" + process.arch);
  stage("fixture-directory-start");
  // Parent directory remains private to runner; Docker only mounts its socket child.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tad-payment-"));
  const socket = path.join(directory, "sock");
  fs.mkdirSync(socket);
  let clients = [];
  try {
    stage("container-start");
    await docker(["run", "--rm", "--detach", "--network", "none", "--name", name,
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
    // Prisma 5 supports unix socket directories via the host query parameter.
    // Explicit datasource overrides prevent accidentally reading an external URL.
    process.env.DATABASE_URL = url.href;
    stage("prisma-import-start");
    const { PrismaClient, Prisma } = require("@prisma/client");
    stage("prisma-imported client=" + (Prisma?.prismaVersion?.client ?? "unknown") +
      " engine=" + (Prisma?.prismaVersion?.engine ?? "unknown"));
    clients = [new PrismaClient({ datasources: { db: { url: url.href } } }),
      new PrismaClient({ datasources: { db: { url: url.href } } })];
    const [first, second] = clients;
    stage("clients-created");
    // Diagnostic only: distinguish explicit engine startup from the first query.
    stage("first-client-connect-start");
    await first.$connect();
    stage("first-client-connected");
    stage("fixture-identity-query-start");
    const identity = await first.$queryRawUnsafe("SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
    stage("fixture-identity-query-complete");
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
    // Prove the current runtime can use the 52-model schema without ownership.
    assert.equal(await sql("SELECT to_regclass('public.payment_intent_owners') IS NULL"), "t");
    assert.equal(first.paymentIntentOwner, undefined);
    stage("service-load-start");
    require("ts-node").register({ transpileOnly: true, project: path.join(api, "tsconfig.json") });
    const { PaymentEvidenceService } = require("../src/modules/payments/services/payment-evidence.service.ts");
    const service = new PaymentEvidenceService(first, {});
    stage("service-loaded");
    const driver = await first.driver.create({ data: {
      fullName: "Synthetic Referrer", phone: "8095550101",
    } });
    stage("fixture-driver-created");
    async function lead(type = "ADVERTISER") {
      return first.lead.create({ data: {
        type, referrerId: driver.id, referrerCode: "FIXTURE",
      } });
    }
    async function payment(leadRow, type = "ADVERTISER_CAMPAIGN") {
      const intent = await first.paymentIntent.create({ data: {
        type, amount: 1000, reference: randomUUID(),
        idempotencyKey: randomUUID(), status: "PENDING", leadId: leadRow.id,
      } });
      const evidence = await service.submitEvidence({
        paymentIntentId: intent.id, fileUrl: "https://fixture.invalid/receipt",
        submittedBy: "fixture-submitter",
      });
      return { intent, evidence };
    }
    const decision = (payment, status, reviewer) => ({
      evidenceId: payment.evidence.id, expectedSubmittedAt: payment.evidence.submittedAt, status, reviewedBy: reviewer,
    });
    async function verifyPayment(payment, status) {
      const row = await first.paymentIntent.findUniqueOrThrow({
        where: { id: payment.intent.id }, include: {
          paymentEvidence: true, paymentVerification: true,
        },
      });
      const confirmed = status === "PAYMENT_CONFIRMED";
      assert.equal(row.status, confirmed ? "PAID" : "REJECTED");
      assert.equal(row.paymentEvidence.reviewStatus, status);
      assert.equal(Boolean(row.paymentVerification), confirmed);
      const tasks = await first.humanReviewTask.findMany({
        where: { entityId: payment.evidence.id, entityType: "PaymentEvidence" },
      });
      assert.equal(tasks.length, 1);
      assert.equal(tasks[0].status, confirmed ? "APPROVED" : "REJECTED");
    assert.equal(tasks[0].payload.fileUrl, row.paymentEvidence.fileUrl);
    assert.equal(tasks[0].payload.submittedAt, row.paymentEvidence.submittedAt.toISOString());
    }
    async function verifyCommission(leadRow, expected, sourceType = "ADVERTISER_SALE") {
      const rows = await first.commission.findMany({
        where: { driverId: driver.id, metadata: { path: ["leadId"], equals: leadRow.id } },
      });
      assert.equal(rows.length, expected);
      const attribution = await first.referralAttribution.findUnique({ where: { leadId: leadRow.id } });
      if (expected) {
        assert.equal(rows[0].amount, 500);
        assert.equal(rows[0].status, "PENDING");
        assert.equal(rows[0].sourceType, sourceType);
        assert.equal(attribution.commissionCreated, true);
        assert.equal(attribution.commissionId, rows[0].reference);
      } else {
        assert.equal(attribution, null);
      }
    }

    stage("first-concurrency-fixture-start");
    const sameLead = await lead();
    const same = await payment(sameLead);
    let [a, b] = pairedServices(PaymentEvidenceService, first, second);
    stage("first-concurrency-review-start");
    const identical = await Promise.all([
      a.reviewEvidence(decision(same, "PAYMENT_CONFIRMED", "fixture-a")),
      b.reviewEvidence(decision(same, "PAYMENT_CONFIRMED", "fixture-b")),
    ]);
    stage("first-concurrency-review-complete");
    assert.ok(identical.every(row => row.reviewStatus === "PAYMENT_CONFIRMED"));
    assert.equal(identical[0].reviewedBy, identical[1].reviewedBy);
    await verifyPayment(same, "PAYMENT_CONFIRMED");
    await verifyCommission(sameLead, 1);
    console.log("PASS same decision concurrently replays one committed result");

    const opposingLead = await lead();
    const opposing = await payment(opposingLead);
    [a, b] = pairedServices(PaymentEvidenceService, first, second);
    const conflicting = await Promise.allSettled([
      a.reviewEvidence(decision(opposing, "PAYMENT_CONFIRMED", "fixture-a")),
      b.reviewEvidence(decision(opposing, "REJECTED", "fixture-b")),
    ]);
    const winner = conflicting.filter(row => row.status === "fulfilled");
    const loser = conflicting.filter(row => row.status === "rejected");
    assert.equal(winner.length, 1);
    assert.equal(loser.length, 1);
    assert.equal(loser[0].reason.getStatus(), 409);
    const finalStatus = winner[0].value.reviewStatus;
    await verifyPayment(opposing, finalStatus);
    await verifyCommission(opposingLead, finalStatus === "PAYMENT_CONFIRMED" ? 1 : 0);
    console.log("PASS opposing decisions leave one coherent terminal state");

    for (const preexisting of [false, true]) {
      const shared = await lead("DRIVER");
      if (preexisting) {
        await first.referralAttribution.create({ data: {
          leadId: shared.id, referrerId: driver.id, referrerCode: "FIXTURE",
        } });
      }
      const [one, two] = await Promise.all([
        payment(shared, "DRIVER_SUBSCRIPTION"), payment(shared, "DRIVER_SUBSCRIPTION"),
      ]);
      [a, b] = pairedServices(PaymentEvidenceService, first, second);
      await Promise.all([
        a.reviewEvidence(decision(one, "PAYMENT_CONFIRMED", "fixture-a")),
        b.reviewEvidence(decision(two, "PAYMENT_CONFIRMED", "fixture-b")),
      ]);
      await verifyPayment(one, "PAYMENT_CONFIRMED");
      await verifyPayment(two, "PAYMENT_CONFIRMED");
      await verifyCommission(shared, 1, "DRIVER_REFERRAL");
    }
    console.log("PASS distinct intents on one lead create one commission, with or without prior attribution");

    // Pause after the actual database read, before allowing its writer to proceed.
    function readGate() {
      let entered, release;
      const arrived = new Promise(resolve => { entered = resolve; });
      const resume = new Promise(resolve => { release = resolve; });
      return { arrived, release, async pause(row) { entered(); await resume; return row; } };
    }
    const resubmit = payment => ({
      paymentIntentId: payment.intent.id,
      fileUrl: "https://fixture.invalid/replacement",
      submittedBy: "fixture-submitter",
    });

    const descriptorLead = await lead();
    const descriptorPayment = await payment(descriptorLead);
    const described = await service.submitEvidence({
      ...resubmit(descriptorPayment),
      fileHash: "a".repeat(64),
      fileSize: 123,
      mimeType: "application/pdf",
      metadata: { source: "synthetic-previous-file" },
    });
    assert.equal(described.fileSize, 123n);
    assert.equal(described.fileHash, "a".repeat(64));
    const cleared = await service.submitEvidence({
      ...resubmit(descriptorPayment),
      fileUrl: "https://fixture.invalid/without-descriptors",
    });
    const persisted = await second.paymentEvidence.findUniqueOrThrow({
      where: { id: descriptorPayment.evidence.id },
    });
    assert.equal(persisted.fileUrl, cleared.fileUrl);
    assert.equal(persisted.fileHash, null);
    assert.equal(persisted.fileSize, null);
    assert.equal(persisted.mimeType, null);
    assert.equal(persisted.metadata, null);
    const descriptorTask = await second.humanReviewTask.findFirstOrThrow({
      where: { entityId: descriptorPayment.evidence.id, entityType: "PaymentEvidence" },
    });
    assert.equal(descriptorTask.payload.fileUrl, persisted.fileUrl);
    assert.equal(descriptorTask.payload.submittedAt, persisted.submittedAt.toISOString());
    console.log("PASS replacement clears previous file descriptors and preserves matching review snapshot");

    const staleLead = await lead();
    const stale = await payment(staleLead);
    const future = new Date(Date.now() + 60000);
    await first.paymentEvidence.update({
      where: { id: stale.evidence.id }, data: { submittedAt: future },
    });
    stale.evidence.submittedAt = future;
    const reviewGate = readGate();
    const pausedReviewer = new PaymentEvidenceService({
      paymentEvidence: {
        async findUnique(args) {
          return reviewGate.pause(await second.paymentEvidence.findUnique(args));
        },
      },
      $transaction: second.$transaction.bind(second),
    }, {});
    const oldReview = pausedReviewer.reviewEvidence(decision(stale, "PAYMENT_CONFIRMED", "fixture-a"));
    const rejectedOldReview = assert.rejects(oldReview, error => error.getStatus() === 409);
    await reviewGate.arrived;
    try {
      const replacement = await service.submitEvidence(resubmit(stale));
      assert.equal(replacement.submittedAt.getTime(), future.getTime() + 1);
      assert.equal(replacement.fileUrl, resubmit(stale).fileUrl);
      const snapshot = await second.humanReviewTask.findFirstOrThrow({
        where: { entityId: stale.evidence.id, entityType: "PaymentEvidence" },
      });
      assert.equal(snapshot.payload.fileUrl, replacement.fileUrl);
      assert.equal(snapshot.payload.submittedAt, replacement.submittedAt.toISOString());
      // A different reviewer can confirm the replacement before the old
      // transaction resumes; identical status alone is not an idempotent replay.
      // Simulate an old browser submitting after the replacement committed.
      await assert.rejects(
        service.reviewEvidence(decision(stale, "PAYMENT_CONFIRMED", "fixture-old-browser")),
        error => error.getStatus() === 409 &&
          error.getResponse().code === "PAYMENT_EVIDENCE_VERSION_CONFLICT",
      );
      const fresh = { ...stale, evidence: replacement };
      await service.reviewEvidence(decision(fresh, "PAYMENT_CONFIRMED", "fixture-b"));
      await assert.rejects(
        service.reviewEvidence(decision(stale, "PAYMENT_CONFIRMED", "fixture-old-browser")),
        error => error.getStatus() === 409,
      );
    } finally {
      reviewGate.release();
    }
    await rejectedOldReview;
    await verifyPayment(stale, "PAYMENT_CONFIRMED");
    await verifyCommission(staleLead, 1);
    console.log("PASS replacement advances version; stale review cannot replay a newer decision");

    const winningLead = await lead();
    const winning = await payment(winningLead);
    const submitGate = readGate();
    const pausedSubmitter = new PaymentEvidenceService({
      $transaction(callback) {
        return second.$transaction(tx => callback({
          paymentIntent: tx.paymentIntent,
          paymentEvidence: {
            async findFirst(args) {
              return submitGate.pause(await tx.paymentEvidence.findFirst(args));
            },
            updateMany: tx.paymentEvidence.updateMany.bind(tx.paymentEvidence),
            findUniqueOrThrow: tx.paymentEvidence.findUniqueOrThrow.bind(tx.paymentEvidence),
          },
        }));
      },
    }, {});
    const oldSubmit = pausedSubmitter.submitEvidence(resubmit(winning));
    const rejectedOldSubmit = assert.rejects(oldSubmit, error => error.getStatus() === 409);
    await submitGate.arrived;
    try {
      await service.reviewEvidence(decision(winning, "PAYMENT_CONFIRMED", "fixture-a"));
    } finally {
      submitGate.release();
    }
    await rejectedOldSubmit;
    await verifyPayment(winning, "PAYMENT_CONFIRMED");
    await verifyCommission(winningLead, 1);
    const finalEvidence = await first.paymentEvidence.findUniqueOrThrow({
      where: { id: winning.evidence.id },
    });
    assert.equal(finalEvidence.fileUrl, winning.evidence.fileUrl);
    console.log("PASS stale resubmission cannot reopen confirmed evidence");

    const missingTaskLead = await lead();
    const missingTask = await payment(missingTaskLead);
    await first.humanReviewTask.deleteMany({
      where: { entityId: missingTask.evidence.id, entityType: "PaymentEvidence" },
    });
    await assert.rejects(service.submitEvidence(resubmit(missingTask)), error => error.getStatus() === 409);
    const preserved = await second.paymentEvidence.findUniqueOrThrow({
      where: { id: missingTask.evidence.id },
    });
    assert.equal(preserved.fileUrl, missingTask.evidence.fileUrl);
    assert.equal(preserved.submittedAt.getTime(), missingTask.evidence.submittedAt.getTime());
    await assert.rejects(service.reviewEvidence(decision(missingTask, "PAYMENT_CONFIRMED", "fixture-a")), error => error.getStatus() === 409);
    const pending = await first.paymentEvidence.findUniqueOrThrow({
      where: { id: missingTask.evidence.id },
    });
    assert.equal(pending.reviewStatus, "SUBMITTED");
    await verifyCommission(missingTaskLead, 0);
    console.log("PASS missing task rolls back replacement and review");

    const { SocialAgentController } = require("../src/modules/social-agent/social-agent.controller.ts");
    const social = new SocialAgentController({}, {}, first);
    const socialPayment = await payment(await lead());
    const paymentTask = await first.humanReviewTask.findFirstOrThrow({
      where: { entityId: socialPayment.evidence.id, entityType: "PaymentEvidence" },
    });
    const admin = { user: { id: "fixture-admin", role: "ADMIN" } };
    for (const method of ["approveReview", "rejectReview"]) {
      await assert.rejects(social[method](paymentTask.id, {}, admin), error => error.getStatus() === 409);
    }
    assert.equal((await second.humanReviewTask.findUniqueOrThrow({
      where: { id: paymentTask.id },
    })).status, "PENDING");
    console.log("PASS social review routes cannot decide payment tasks");

    for (const mismatch of ["fileUrl", "submittedAt", "amount", "duplicate"]) {
      const snapshotLead = await lead();
      const snapshotPayment = await payment(snapshotLead);
      const snapshotTask = await first.humanReviewTask.findFirstOrThrow({
        where: { entityId: snapshotPayment.evidence.id },
      });
      let duplicateTaskId;
      if (mismatch === "amount") {
        await second.paymentIntent.update({
          where: { id: snapshotPayment.intent.id }, data: { amount: 1001 },
        });
      } else if (mismatch === "duplicate") {
        const duplicate = await second.humanReviewTask.create({ data: {
          type: snapshotTask.type, entityId: snapshotTask.entityId,
          entityType: snapshotTask.entityType, status: "PENDING",
          payload: { ...snapshotTask.payload, fileUrl: "https://fixture.invalid/duplicate" },
        } });
        duplicateTaskId = duplicate.id;
      } else {
        await second.humanReviewTask.update({
          where: { id: snapshotTask.id },
          data: { payload: { ...snapshotTask.payload, [mismatch]: "stale" } },
        });
      }
      for (const status of ["PAYMENT_CONFIRMED", "REJECTED"]) {
        await assert.rejects(
          service.reviewEvidence(decision(snapshotPayment, status, "fixture-a")),
          error => error.getStatus() === 409,
        );
        const untouched = await second.paymentIntent.findUniqueOrThrow({
          where: { id: snapshotPayment.intent.id },
          include: { paymentEvidence: true, paymentVerification: true },
        });
        assert.equal(untouched.status, "UNDER_REVIEW");
        assert.equal(untouched.paymentEvidence.reviewStatus, "SUBMITTED");
        assert.equal(untouched.paymentVerification, null);
        assert.equal(await second.humanReviewTask.count({
          where: { entityId: snapshotPayment.evidence.id, status: "PENDING" },
        }), mismatch === "duplicate" ? 2 : 1);
        await verifyCommission(snapshotLead, 0);
      }
      // Remove only the deliberate duplicate after verifying both decisions.
      if (duplicateTaskId) await second.humanReviewTask.delete({ where: { id: duplicateTaskId } });
    }
    console.log("PASS stale financial snapshots and duplicate pending tasks roll back decisions");

    const amountLead = await lead();
    const amountPayment = await payment(amountLead);
    for (const amountConfirmed of [999, 1001, 0, 1000.5]) {
      await assert.rejects(service.reviewEvidence({
        ...decision(amountPayment, "PAYMENT_CONFIRMED", "fixture-a"), amountConfirmed,
      }), error => error.getStatus() === 409);
    }
    const amountPending = await second.paymentIntent.findUniqueOrThrow({
      where: { id: amountPayment.intent.id },
      include: { paymentEvidence: true, paymentVerification: true },
    });
    assert.equal(amountPending.status, "UNDER_REVIEW");
    assert.equal(amountPending.paymentEvidence.reviewStatus, "SUBMITTED");
    assert.equal(amountPending.paymentVerification, null);
    assert.equal((await second.humanReviewTask.findFirstOrThrow({
      where: { entityId: amountPayment.evidence.id },
    })).status, "PENDING");
    await verifyCommission(amountLead, 0);
    await service.reviewEvidence({
      ...decision(amountPayment, "PAYMENT_CONFIRMED", "fixture-b"), amountConfirmed: 1000,
    });
    await verifyPayment(amountPayment, "PAYMENT_CONFIRMED");
    await verifyCommission(amountLead, 1);
    console.log("PASS inconsistent full payment amounts roll back before confirmation");

    for (const terminal of ["PAID", "REFUNDED", "FAILED", "EXPIRED", "REJECTED"]) {
      for (const status of ["PAYMENT_CONFIRMED", "REJECTED"]) {
        const terminalLead = await lead();
        const terminalPayment = await payment(terminalLead);
        await second.paymentIntent.update({
          where: { id: terminalPayment.intent.id }, data: { status: terminal },
        });
        await assert.rejects(
          service.reviewEvidence(decision(terminalPayment, status, "fixture-a")),
          error => error.getStatus() === 409,
        );
        const untouched = await first.paymentIntent.findUniqueOrThrow({
          where: { id: terminalPayment.intent.id },
          include: { paymentEvidence: true, paymentVerification: true },
        });
        assert.equal(untouched.status, terminal);
        assert.equal(untouched.paymentEvidence.reviewStatus, "SUBMITTED");
        assert.equal(untouched.paymentVerification, null);
        assert.equal((await first.humanReviewTask.findFirstOrThrow({
          where: { entityId: terminalPayment.evidence.id },
        })).status, "PENDING");
        await verifyCommission(terminalLead, 0);
      }
    }
    console.log("PASS fresh evidence decisions cannot overwrite terminal payment intents");

    // Two controllers with independent real clients observe the same missing
    // reference. The only provider here is a side-effect-free local fixture.
    const { PaymentIntentController } = require("../src/modules/payments/payment-intent.controller.ts");
    async function raceCreation(changes) {
      let arrived = 0, release;
      const barrier = new Promise(resolve => { release = resolve; });
      const keys = [];
      const provider = {
        providerType: "MANUAL_TRANSFER",
        async createPaymentIntent(input) {
          keys.push(input.idempotencyKey);
          return { id: input.reference, status: "CREATED", paymentInstructions: "fixture only",
            expiresAt: new Date("2027-01-01T00:00:00Z") };
        },
      };
      const controllers = [first, second].map(client => new PaymentIntentController({
        paymentIntent: {
          async findUnique(args) {
            const row = await client.paymentIntent.findUnique(args);
            if (++arrived <= 2) {
              if (arrived === 2) release();
              await barrier;
            }
            return row;
          },
          create: client.paymentIntent.create.bind(client.paymentIntent),
        },
        lead: client.lead,
      }, service, () => provider, provider));
      const reference = "REF-" + randomUUID();
      const payload = { reference, type: "ADVERTISER_CAMPAIGN", amount: 1000 };
      const results = await Promise.allSettled(controllers.map((controller, i) =>
        controller.createIntent({ user: { id: "fixture-admin-" + i, role: "ADMIN" } },
          { ...payload, ...changes[i] })));
      assert.deepEqual(keys, ["payment-intent:" + reference, "payment-intent:" + reference]);
      assert.equal(await first.paymentIntent.count({ where: { reference } }), 1);
      return results;
    }
    const sameCreation = await raceCreation([{}, {}]);
    assert.ok(sameCreation.every(result => result.status === "fulfilled"));
    assert.equal(sameCreation[0].value.id, sameCreation[1].value.id);
    assert.equal(sameCreation.filter(result => result.value.idempotencyReplay === true).length, 1);
    const differentCreation = await raceCreation([{}, { amount: 1001 }]);
    assert.equal(differentCreation.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(differentCreation.find(result => result.status === "rejected").reason.getStatus(), 409);
    console.log("PASS same-reference intent races preserve one committed financial tuple");

    for (const status of ["CANCELLED", "REDIRECTED", "UNKNOWN"]) {
      const blocked = await first.paymentIntent.create({ data: {
        type: "ADVERTISER_CAMPAIGN", amount: 1000,
        reference: randomUUID(), idempotencyKey: randomUUID(), status,
      } });
      await assert.rejects(service.submitEvidence({
        paymentIntentId: blocked.id, fileUrl: "https://fixture.invalid/blocked",
        submittedBy: "fixture-submitter",
      }), error => error.getStatus() === 409);
      assert.equal(await second.paymentEvidence.count({
        where: { paymentIntentId: blocked.id },
      }), 0);
      assert.equal((await second.paymentIntent.findUniqueOrThrow({
        where: { id: blocked.id },
      })).status, status);
    }

    const cancelled = await payment(await lead());
    const cancelGate = readGate();
    const pausedReplacement = new PaymentEvidenceService({
      $transaction(callback) {
        return first.$transaction(tx => callback({
          paymentIntent: tx.paymentIntent,
          paymentEvidence: {
            async findFirst(args) {
              return cancelGate.pause(await tx.paymentEvidence.findFirst(args));
            },
            updateMany: tx.paymentEvidence.updateMany.bind(tx.paymentEvidence),
            findUniqueOrThrow: tx.paymentEvidence.findUniqueOrThrow.bind(tx.paymentEvidence),
          },
          humanReviewTask: tx.humanReviewTask,
        }));
      },
    }, {});
    const originalTask = await second.humanReviewTask.findFirstOrThrow({
      where: { entityId: cancelled.evidence.id },
    });
    const pendingReplacement = pausedReplacement.submitEvidence(resubmit(cancelled));
    const rejectedReplacement = assert.rejects(pendingReplacement, error => error.getStatus() === 409);
    await cancelGate.arrived;
    try {
      await second.paymentIntent.update({
        where: { id: cancelled.intent.id }, data: { status: "CANCELLED" },
      });
    } finally {
      cancelGate.release();
    }
    await rejectedReplacement;
    const preservedEvidence = await second.paymentEvidence.findUniqueOrThrow({
      where: { id: cancelled.evidence.id },
    });
    assert.equal(preservedEvidence.fileUrl, cancelled.evidence.fileUrl);
    assert.equal(preservedEvidence.submittedAt.getTime(), cancelled.evidence.submittedAt.getTime());
    assert.deepEqual((await second.humanReviewTask.findUniqueOrThrow({
      where: { id: originalTask.id },
    })).payload, originalTask.payload);
    assert.equal((await second.paymentIntent.findUniqueOrThrow({
      where: { id: cancelled.intent.id },
    })).status, "CANCELLED");
    console.log("PASS unsupported intake states and concurrent cancellation preserve evidence and review task");

    const rollbackLead = await lead();
    const rollbackPayment = await payment(rollbackLead);
    // A real SQL constraint fails AFTER the payment, verification, commission
    // and attribution writes, when the final lead conversion is attempted.
    assert.match(rollbackLead.id, /^[a-f0-9-]{36}$/);
    await sql("ALTER TABLE leads ADD CONSTRAINT fixture_reject_conversion CHECK (id <> '" +
      rollbackLead.id + "' OR status <> 'CONVERTED')");
    await assert.rejects(
      service.reviewEvidence(decision(rollbackPayment, "PAYMENT_CONFIRMED", "fixture-a")),
      error => error.code === "P2004" || /fixture_reject_conversion/.test(error.message),
    );
    const rolled = await first.paymentIntent.findUniqueOrThrow({
      where: { id: rollbackPayment.intent.id },
      include: { paymentEvidence: true, paymentVerification: true },
    });
    assert.equal(rolled.status, "UNDER_REVIEW");
    assert.equal(rolled.paymentEvidence.reviewStatus, "SUBMITTED");
    assert.equal(rolled.paymentVerification, null);
    assert.equal((await first.humanReviewTask.findFirstOrThrow({
      where: { entityId: rollbackPayment.evidence.id },
    })).status, "PENDING");
    await verifyCommission(rollbackLead, 0);
    assert.equal((await first.lead.findUniqueOrThrow({ where: { id: rollbackLead.id } })).status, "NEW");
    await sql("ALTER TABLE leads DROP CONSTRAINT fixture_reject_conversion");
    await service.reviewEvidence(decision(rollbackPayment, "PAYMENT_CONFIRMED", "fixture-b"));
    await verifyPayment(rollbackPayment, "PAYMENT_CONFIRMED");
    await verifyCommission(rollbackLead, 1);
    console.log("PASS database failure rolls back all effects and a retry succeeds");

    // Keep every payment regression above on the actual pre-EXPAND runtime.
    assert.equal(await sql("SELECT to_regclass('public.payment_intent_owners') IS NULL"), "t");
    console.log("PASS payment runtime without ownership registry");
    // The pending migration remains immutable. Verify its physical contract
    // independently of the generated client, only in this disposable fixture.
    await sql("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;");
    await sql(fs.readFileSync(path.join(api,
      "prisma/migrations/20261128_payment_intent_ownership_expand/migration.sql"), "utf8"));
    const ownerPayment = await payment(await lead("DRIVER"), "DRIVER_SUBSCRIPTION");
    const advertiser = await first.advertiser.create({ data: {
      companyName: "Synthetic Owner", contactName: "Fixture",
      email: "owner@example.invalid",
    } });
    const ownerId = ownerPayment.intent.id;
    const insertOwner = (intentId, driverId, advertiserId, actor) =>
      first.$executeRawUnsafe(
        "INSERT INTO payment_intent_owners (payment_intent_id, driver_id, advertiser_id, assigned_by) VALUES ($1, $2, $3::uuid, $4)",
        intentId, driverId, advertiserId, actor,
      );
    const pgError = code => error => error.code === "P2010" && error.meta?.code === code;
    const ownerCount = async () => (await second.$queryRawUnsafe(
      "SELECT count(*)::int AS count FROM payment_intent_owners"
    ))[0].count;
    assert.equal(await ownerCount(), 0);
    await assert.rejects(insertOwner(ownerId, null, null, "fixture-operator"), pgError("23514"));
    await assert.rejects(insertOwner(ownerId, driver.id, advertiser.id, "fixture-operator"), pgError("23514"));
    await assert.rejects(insertOwner(ownerId, randomUUID(), null, "fixture-operator"), pgError("23503"));
    await assert.rejects(insertOwner(ownerId, driver.id, null, " "), pgError("23514"));
    await assert.rejects(insertOwner(randomUUID(), driver.id, null, "fixture-operator"), pgError("23503"));
    await assert.rejects(insertOwner(ownerId, null, randomUUID(), "fixture-operator"), pgError("23503"));
    await insertOwner(ownerId, driver.id, null, "fixture-operator");
    await assert.rejects(insertOwner(ownerId, null, advertiser.id, "fixture-operator"), pgError("23505"));
    assert.equal(await ownerCount(), 1);
    const [storedOwner] = await second.$queryRawUnsafe(
      "SELECT driver_id, advertiser_id FROM payment_intent_owners WHERE payment_intent_id = $1", ownerId
    );
    assert.equal(storedOwner.driver_id, driver.id);
    assert.equal(storedOwner.advertiser_id, null);
    const advertiserPayment = await payment(await lead());
    await insertOwner(advertiserPayment.intent.id, null, advertiser.id, "fixture-operator");
    assert.equal(await ownerCount(), 2);
    assert.equal(await sql("SELECT relrowsecurity FROM pg_class WHERE oid = 'payment_intent_owners'::regclass"), "t");
    assert.equal(await sql("SELECT has_table_privilege('anon', 'payment_intent_owners', 'SELECT')"), "f");
    assert.equal(await sql("SELECT has_table_privilege('authenticated', 'payment_intent_owners', 'INSERT')"), "f");
    await verifyPayment(rollbackPayment, "PAYMENT_CONFIRMED");
    console.log("PASS additive ownership registry: one explicit owner, foreign keys, actor and RLS");

    {
      // Experimental assignment contract, fixture-only. A trusted operator and
      // reviewed payer evidence are assumed here; this is NOT an authorization
      // service. The registry does not yet store a durable evidence reference.
      // All writers in a future implementation must use the same lock protocol.
      async function assignFixtureOwner(client, intentId, owner, actor) {
        assert.ok(typeof actor === "string" && actor.trim(), "missing actor");
        assert.ok(["DRIVER", "ADVERTISER"].includes(owner.role), "unknown owner role");
        return client.$transaction(async tx => {
          const [intent] = await tx.$queryRaw`
            SELECT type FROM payment_intents WHERE id = ${intentId} FOR UPDATE
          `;
          if (!intent) throw new Error("OWNER_INTENT_MISSING");
          const expected = owner.role === "DRIVER"
            ? "DRIVER_SUBSCRIPTION" : "ADVERTISER_CAMPAIGN";
          if (intent.type !== expected) throw new Error("OWNER_TYPE_MISMATCH");

          const driverId = owner.role === "DRIVER" ? owner.id : null;
          const advertiserId = owner.role === "ADVERTISER" ? owner.id : null;
          const [existing] = await tx.$queryRaw`
            SELECT driver_id, advertiser_id, assigned_by, assigned_at
            FROM payment_intent_owners WHERE payment_intent_id = ${intentId}
          `;
          if (existing) {
            if (existing.driver_id !== driverId || existing.advertiser_id !== advertiserId) {
              throw new Error("OWNER_CONFLICT");
            }
            return { replay: true, ...existing };
          }
          // FK constraints verify existence; the intent lock serializes writers.
          const [created] = await tx.$queryRaw`
            INSERT INTO payment_intent_owners
              (payment_intent_id, driver_id, advertiser_id, assigned_by)
            VALUES (${intentId}, ${driverId}, ${advertiserId}::uuid, ${actor})
            RETURNING driver_id, advertiser_id, assigned_by, assigned_at
          `;
          return { replay: false, ...created };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      }

      const secondDriver = await first.driver.create({ data: {
        fullName: "Synthetic Second Owner", phone: "8095550199",
      } });
      const candidateA = { role: "DRIVER", id: driver.id };
      const candidateB = { role: "DRIVER", id: secondDriver.id };
      const candidateAdvertiser = { role: "ADVERTISER", id: advertiser.id };
      const sameOwner = await payment(await lead("DRIVER"), "DRIVER_SUBSCRIPTION");
      const conflictOwner = await payment(await lead("DRIVER"), "DRIVER_SUBSCRIPTION");
      const beforeAssignment = await ownerCount();

      await assert.rejects(assignFixtureOwner(first, sameOwner.intent.id,
        candidateAdvertiser, "fixture-actor-a"), /OWNER_TYPE_MISMATCH/);
      await assert.rejects(assignFixtureOwner(first, advertiserPayment.intent.id,
        candidateA, "fixture-actor-a"), /OWNER_TYPE_MISMATCH/);
      await assert.rejects(assignFixtureOwner(first, randomUUID(),
        candidateA, "fixture-actor-a"), /OWNER_INTENT_MISSING/);
      await assert.rejects(assignFixtureOwner(first, sameOwner.intent.id,
        { role: "DRIVER", id: randomUUID() }, "fixture-actor-a"), pgError("23503"));
      assert.equal(await ownerCount(), beforeAssignment);

      const assignments = await Promise.all([
        assignFixtureOwner(first, sameOwner.intent.id, candidateA, "fixture-actor-a"),
        assignFixtureOwner(second, sameOwner.intent.id, candidateA, "fixture-actor-b"),
      ]);
      const original = assignments.find(row => !row.replay);
      const replay = assignments.find(row => row.replay);
      assert.ok(original && replay);
      assert.equal(original.assigned_by, replay.assigned_by);
      assert.equal(original.assigned_at.getTime(), replay.assigned_at.getTime());
      assert.equal(original.driver_id, candidateA.id);
      assert.equal(await ownerCount(), beforeAssignment + 1);

      const races = await Promise.allSettled([
        assignFixtureOwner(first, conflictOwner.intent.id, candidateA, "fixture-actor-a"),
        assignFixtureOwner(second, conflictOwner.intent.id, candidateB, "fixture-actor-b"),
      ]);
      const winners = races.filter(row => row.status === "fulfilled");
      const losers = races.filter(row => row.status === "rejected");
      assert.equal(winners.length, 1);
      assert.equal(losers.length, 1);
      assert.match(losers[0].reason.message, /OWNER_CONFLICT/);
      const assignmentWinner = winners[0].value;
      assert.equal(assignmentWinner.replay, false);
      const [persisted] = await second.$queryRaw`
        SELECT driver_id, assigned_by, assigned_at
        FROM payment_intent_owners WHERE payment_intent_id = ${conflictOwner.intent.id}
      `;
      assert.equal(persisted.driver_id, assignmentWinner.driver_id);
      assert.equal(persisted.assigned_by, assignmentWinner.assigned_by);
      assert.equal(persisted.assigned_at.getTime(), assignmentWinner.assigned_at.getTime());
      assert.equal(await ownerCount(), beforeAssignment + 2);
      assert.equal((await first.paymentIntent.findUniqueOrThrow({
        where: { id: sameOwner.intent.id },
      })).status, "UNDER_REVIEW");
      console.log("PASS fixture ownership assignment: type checks, replay and conflicting concurrent owners");

      // Read-isolation rehearsal only: the caller is a synthetic, previously
      // verified principal. Never derive it from request-supplied owner fields.
      async function readFixtureOwnedIntent(client, reference, principal) {
        if (!principal || typeof principal.id !== "string" || !principal.id.trim()) {
          return null;
        }
        let rows;
        if (principal.role === "DRIVER") {
          rows = await client.$queryRaw`
            SELECT p.id, p.reference, p.type, p.amount, p.currency, p.status
            FROM payment_intents p
            JOIN payment_intent_owners o ON o.payment_intent_id = p.id
            WHERE p.reference = ${reference}
              AND p.type = 'DRIVER_SUBSCRIPTION'
              AND o.driver_id = ${principal.id}
          `;
        } else if (principal.role === "ADVERTISER") {
          rows = await client.$queryRaw`
            SELECT p.id, p.reference, p.type, p.amount, p.currency, p.status
            FROM payment_intents p
            JOIN payment_intent_owners o ON o.payment_intent_id = p.id
            WHERE p.reference = ${reference}
              AND p.type = 'ADVERTISER_CAMPAIGN'
              AND o.advertiser_id = ${principal.id}::uuid
          `;
        } else {
          return null;
        }
        return rows[0] ?? null;
      }

      const secondAdvertiser = await first.advertiser.create({ data: {
        companyName: "Synthetic Second Advertiser", contactName: "Fixture",
        email: "owner-b@example.invalid",
      } });
      const candidateAdvertiserB = { role: "ADVERTISER", id: secondAdvertiser.id };
      const otherAdvertiserPayment = await payment(await lead());
      await assignFixtureOwner(first, otherAdvertiserPayment.intent.id,
        candidateAdvertiserB, "fixture-actor-a");

      const unboundPayment = await payment(await lead("DRIVER"), "DRIVER_SUBSCRIPTION");
      const inconsistentPayment = await payment(await lead());
      // Intentionally invalid historical linkage in a disposable database:
      // the existing XOR/FK constraints do not enforce matching payment type.
      await insertOwner(inconsistentPayment.intent.id, driver.id, null, "fixture-operator");
      const countBeforeReads = await ownerCount();

      const visible = await readFixtureOwnedIntent(second, sameOwner.intent.reference, candidateA);
      assert.deepEqual(visible, {
        id: sameOwner.intent.id,
        reference: sameOwner.intent.reference,
        type: "DRIVER_SUBSCRIPTION",
        amount: sameOwner.intent.amount,
        currency: sameOwner.intent.currency,
        status: "UNDER_REVIEW",
      });
      assert.equal(await readFixtureOwnedIntent(second, sameOwner.intent.reference, candidateB), null);
      assert.equal(await readFixtureOwnedIntent(second, sameOwner.intent.reference, candidateAdvertiser), null);
      assert.equal(await readFixtureOwnedIntent(second, advertiserPayment.intent.reference, candidateA), null);
      assert.equal((await readFixtureOwnedIntent(second, advertiserPayment.intent.reference,
        candidateAdvertiser)).id, advertiserPayment.intent.id);
      assert.equal(await readFixtureOwnedIntent(second, advertiserPayment.intent.reference,
        candidateAdvertiserB), null);
      assert.equal((await readFixtureOwnedIntent(second, otherAdvertiserPayment.intent.reference,
        candidateAdvertiserB)).id, otherAdvertiserPayment.intent.id);
      assert.equal(await readFixtureOwnedIntent(second, otherAdvertiserPayment.intent.reference,
        candidateAdvertiser), null);

      for (const principal of [null, { role: "DRIVER", id: "" }, { role: "GUEST", id: driver.id }]) {
        assert.equal(await readFixtureOwnedIntent(second, sameOwner.intent.reference, principal), null);
      }
      assert.equal(await readFixtureOwnedIntent(second, unboundPayment.intent.reference, candidateA), null);
      assert.equal(await readFixtureOwnedIntent(second, inconsistentPayment.intent.reference, candidateA), null);
      assert.equal(await readFixtureOwnedIntent(second, randomUUID(), candidateA), null);
      const winningPrincipal = assignmentWinner.driver_id === candidateA.id ? candidateA : candidateB;
      const losingPrincipal = winningPrincipal === candidateA ? candidateB : candidateA;
      assert.equal((await readFixtureOwnedIntent(second, conflictOwner.intent.reference,
        winningPrincipal)).id, conflictOwner.intent.id);
      assert.equal(await readFixtureOwnedIntent(second, conflictOwner.intent.reference, losingPrincipal), null);
      assert.equal(await ownerCount(), countBeforeReads);
      console.log("PASS fixture ownership reads: same-role isolation, unknown owner, type and safe projection");

      // Payment review, referral credit and caller-controlled metadata do not
      // establish the independent identity binding required for ownership.
      {
        const baselineOwners = await ownerCount();
        await verifyPayment(rollbackPayment, "PAYMENT_CONFIRMED");
        await verifyCommission(rollbackLead, 1);
        for (const principal of [candidateAdvertiser, candidateAdvertiserB, candidateA]) {
          assert.equal(await readFixtureOwnedIntent(second,
            rollbackPayment.intent.reference, principal), null);
        }

        await first.paymentIntent.update({
          where: { id: unboundPayment.intent.id },
          data: { metadata: {
            ownerId: candidateA.id,
            ownerRole: candidateA.role,
            verified: true,
            customerInfo: { phone: "8095550101" },
          } },
        });
        const linkedLead = await first.lead.findUniqueOrThrow({
          where: { id: unboundPayment.intent.leadId },
        });
        assert.equal(linkedLead.referrerId, candidateA.id);
        assert.equal(await readFixtureOwnedIntent(second,
          unboundPayment.intent.reference, candidateA), null);

        await service.reviewEvidence(decision(unboundPayment,
          "PAYMENT_CONFIRMED", "fixture-reviewer"));
        await verifyPayment(unboundPayment, "PAYMENT_CONFIRMED");
        for (const principal of [candidateA, candidateB, candidateAdvertiser]) {
          assert.equal(await readFixtureOwnedIntent(second,
            unboundPayment.intent.reference, principal), null);
        }
        assert.equal(await ownerCount(), baselineOwners);
        console.log("PASS fixture payment confirmation and metadata do not establish ownership");
      }


    }

    // Experimental persistence contract, only after all runtime regressions.
    // This table is NOT a migration or an approved production schema.
    {
      // Fixture-only column and trigger. The generated Prisma schema remains
      // unchanged; ordinary writers cannot reset the revision by supplying it.
      await sql(`ALTER TABLE payment_intents ADD COLUMN fixture_financial_revision
        bigint NOT NULL DEFAULT 0 CHECK (fixture_financial_revision >= 0)`);
      await sql(`CREATE FUNCTION fixture_advance_financial_revision()
        RETURNS trigger LANGUAGE plpgsql AS $fixture_revision$
        BEGIN
          IF TG_OP = 'INSERT' THEN
            IF NEW.fixture_financial_revision <> 0 THEN
              RAISE EXCEPTION 'FIXTURE_REVISION_WRITE_FORBIDDEN';
            END IF;
            RETURN NEW;
          END IF;
          IF NEW.fixture_financial_revision IS DISTINCT FROM OLD.fixture_financial_revision THEN
            RAISE EXCEPTION 'FIXTURE_REVISION_WRITE_FORBIDDEN';
          END IF;
          IF ROW(NEW.amount, NEW.currency, NEW.type, NEW.lead_id,
                 NEW.provider, NEW.provider_ref, NEW.reference, NEW.idempotency_key)
            IS DISTINCT FROM ROW(OLD.amount, OLD.currency, OLD.type, OLD.lead_id,
                 OLD.provider, OLD.provider_ref, OLD.reference, OLD.idempotency_key) THEN
            NEW.fixture_financial_revision := OLD.fixture_financial_revision + 1;
          END IF;
          RETURN NEW;
        END;
        $fixture_revision$`);
      await sql(`CREATE TRIGGER fixture_financial_revision_guard
        BEFORE INSERT OR UPDATE ON payment_intents FOR EACH ROW
        EXECUTE FUNCTION fixture_advance_financial_revision()`);
      // Candidate attestation is separate from the immutable EXPAND migration.
      // Source provenance and principals are deliberately synthetic in this test.
      await sql(`CREATE TABLE fixture_owner_attestations (
        id text PRIMARY KEY,
        payment_intent_id text NOT NULL UNIQUE REFERENCES payment_intent_owners(payment_intent_id),
        owner_role text NOT NULL CHECK (owner_role IN ('DRIVER', 'ADVERTISER')),
        owner_id text NOT NULL CHECK (length(btrim(owner_id)) > 0),
        source_ref text NOT NULL CHECK (length(btrim(source_ref)) > 0),
        source_version text NOT NULL CHECK (length(btrim(source_version)) > 0),
        verified_by text NOT NULL CHECK (length(btrim(verified_by)) > 0),
        verified_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await sql(`CREATE FUNCTION fixture_immutable_owner_assignment()
        RETURNS trigger LANGUAGE plpgsql AS $fixture_owner$
        BEGIN
          RAISE EXCEPTION 'FIXTURE_OWNER_ASSIGNMENT_IMMUTABLE';
        END;
        $fixture_owner$`);
      await sql(`CREATE TRIGGER fixture_owner_assignment_guard
        BEFORE UPDATE OR DELETE ON payment_intent_owners FOR EACH ROW
        EXECUTE FUNCTION fixture_immutable_owner_assignment()`);
      await sql(`CREATE TRIGGER fixture_owner_attestation_guard
        BEFORE UPDATE OR DELETE ON fixture_owner_attestations FOR EACH ROW
        EXECUTE FUNCTION fixture_immutable_owner_assignment()`);

      // Explicit account-level security gate, independent of operating/payment
      // status. This is a disposable candidate, not the live session registry.
      await sql(`CREATE TABLE fixture_owner_access (
        owner_role text NOT NULL CHECK (owner_role IN ('DRIVER', 'ADVERTISER')),
        owner_id text NOT NULL CHECK (length(btrim(owner_id)) > 0),
        revoked_at timestamp(3),
        revoked_by text,
        reason text,
        PRIMARY KEY (owner_role, owner_id),
        CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND reason IS NULL)
          OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND reason IS NOT NULL
            AND length(btrim(revoked_by)) > 0 AND length(btrim(reason)) > 0))
      )`);
      await sql(`CREATE FUNCTION fixture_guard_owner_access()
        RETURNS trigger LANGUAGE plpgsql AS $fixture_access$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'FIXTURE_ACCESS_HISTORY_IMMUTABLE';
          END IF;
          IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
            OR ROW(OLD.owner_role, OLD.owner_id) IS DISTINCT FROM ROW(NEW.owner_role, NEW.owner_id) THEN
            RAISE EXCEPTION 'FIXTURE_ACCESS_HISTORY_IMMUTABLE';
          END IF;
          RETURN NEW;
        END;
        $fixture_access$`);
      await sql(`CREATE TRIGGER fixture_owner_access_guard
        BEFORE UPDATE OR DELETE ON fixture_owner_access FOR EACH ROW
        EXECUTE FUNCTION fixture_guard_owner_access()`);

      function principalActor(principal) {
        if (!principal || !["DRIVER", "ADVERTISER"].includes(principal.role) ||
            typeof principal.id !== "string" || !principal.id.trim()) {
          throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
        }
        return principal.role + ":" + principal.id;
      }

      async function assertActivePrincipal(client, principal, lock = false) {
        principalActor(principal);
        const rows = lock ? await client.$queryRaw`
          SELECT revoked_at FROM fixture_owner_access
          WHERE owner_role = ${principal.role} AND owner_id = ${principal.id} FOR SHARE
        ` : await client.$queryRaw`
          SELECT revoked_at FROM fixture_owner_access
          WHERE owner_role = ${principal.role} AND owner_id = ${principal.id}
        `;
        if (rows.length !== 1 || rows[0].revoked_at !== null) {
          throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
        }
      }

      async function lockPrincipalAccess(tx, hooks) {
        if (!hooks.principal) return;
        if (hooks.beforeAccess) await hooks.beforeAccess(tx);
        await assertActivePrincipal(tx, hooks.principal, true);
        if (hooks.afterAccess) await hooks.afterAccess(tx);
      }

      async function authorizeOwner(client, principal, request) {
        if (principalActor(principal) !== request.actor_id) throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
        await assertActivePrincipal(client, principal);
        const [owner] = await client.$queryRaw`
          SELECT p.type, o.driver_id, o.advertiser_id, a.id, a.owner_role, a.owner_id
          FROM payment_intents p
          JOIN payment_intent_owners o ON o.payment_intent_id = p.id
          JOIN fixture_owner_attestations a ON a.payment_intent_id = p.id
          WHERE p.id = ${request.intent_id}
        `;
        const driverOwner = principal.role === "DRIVER";
        if (!owner || owner.owner_role !== principal.role || owner.owner_id !== principal.id ||
            owner.type !== (driverOwner ? "DRIVER_SUBSCRIPTION" : "ADVERTISER_CAMPAIGN") ||
            (driverOwner ? owner.driver_id !== principal.id || owner.advertiser_id !== null
              : owner.advertiser_id !== principal.id || owner.driver_id !== null)) {
          throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
        }
        return owner.id;
      }

      async function assertNoAttestedOwner(client, intentId) {
        const rows = await client.$queryRaw`
          SELECT id FROM fixture_owner_attestations WHERE payment_intent_id = ${intentId}
        `;
        if (rows.length) throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
      }

      async function assertOwnerBinding(client, principal, binding) {
        if (binding.owner_attestation_id === null && !principal && binding.actor_id === "fixture-operator") {
          await assertNoAttestedOwner(client, binding.intent_id);
          return;
        }
        if (await authorizeOwner(client, principal, binding) !== binding.owner_attestation_id) {
          throw new Error("FIXTURE_OWNER_ACCESS_DENIED");
        }
      }

      await sql(`CREATE TABLE fixture_receipt_reservations (
        operation_id text PRIMARY KEY,
        object_key text NOT NULL UNIQUE,
        actor_id text NOT NULL,
        intent_id text NOT NULL REFERENCES payment_intents(id),
        evidence_id text NOT NULL REFERENCES payment_evidence(id),
        evidence_version timestamp(3) NOT NULL,
        intent_amount double precision NOT NULL,
        intent_currency text NOT NULL,
        intent_type text NOT NULL,
        intent_lead_id text,
        intent_provider text,
        intent_provider_ref text,
        intent_reference text NOT NULL,
        intent_idempotency_key text NOT NULL,
        intent_revision bigint NOT NULL CHECK (intent_revision >= 0),
        review_task_id text NOT NULL,
        owner_attestation_id text REFERENCES fixture_owner_attestations(id),
        digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
        size_bytes integer NOT NULL CHECK (size_bytes > 0),
        committed_at timestamp(3),
        UNIQUE (evidence_id, evidence_version)
      )`);
      const { measureReceiptBytes } = require("../src/modules/payments/services/receipt-byte-integrity.ts");
      const { createReceiptObjectIdentity } = require("../src/modules/payments/services/receipt-evidence-binding.ts");
      const digest = await measureReceiptBytes((async function* () {
        yield Buffer.from("synthetic receipt");
      })(), 1024);

      async function reservationFor(payment) {
        // One database row snapshot for all terms and their revision. The
        // evidence version and actor are still synthetic fixture inputs.
        const [intent] = await first.$queryRaw`
          SELECT amount, currency, type, lead_id, provider, provider_ref,
            reference, idempotency_key, fixture_financial_revision
          FROM payment_intents WHERE id = ${payment.intent.id}
        `;
        assert.ok(intent);
        const tasks = await first.humanReviewTask.findMany({ where: {
          type: "PAYMENT_VERIFICATION", entityType: "PaymentEvidence",
          entityId: payment.evidence.id, status: "PENDING",
        } });
        assert.equal(tasks.length, 1, "FIXTURE_REVIEW_TASK_CAPTURE_CONFLICT");
        return {
          operation_id: randomUUID(),
          object_key: createReceiptObjectIdentity().key,
          actor_id: "fixture-operator",
          intent_id: payment.intent.id,
          evidence_id: payment.evidence.id,
          evidence_version: payment.evidence.submittedAt,
          intent_amount: intent.amount,
          intent_currency: intent.currency,
          intent_type: intent.type,
          intent_lead_id: intent.lead_id,
          intent_provider: intent.provider,
          intent_provider_ref: intent.provider_ref,
          intent_reference: intent.reference,
          intent_idempotency_key: intent.idempotency_key,
          intent_revision: intent.fixture_financial_revision,
          review_task_id: tasks[0].id,
          owner_attestation_id: null,
          digest: digest.sha256,
          size_bytes: digest.size,
        };
      }

      function checkReservation(row, expected) {
        assert.ok(row, "FIXTURE_RESERVATION_MISSING");
        for (const key of ["operation_id", "object_key", "actor_id",
          "intent_id", "evidence_id", "evidence_version", "intent_amount",
          "intent_currency", "intent_type", "intent_lead_id", "intent_provider",
          "intent_provider_ref", "intent_reference", "intent_idempotency_key", "intent_revision",
          "review_task_id", "owner_attestation_id", "digest", "size_bytes"]) {
          if (!require("node:util").isDeepStrictEqual(row[key], expected[key])) {
            throw new Error("FIXTURE_RESERVATION_CONFLICT");
          }
        }
      }

      async function reserve(client, input) {
        return client.$transaction(tx => reserveWithin(tx, input),
          { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      }

      // Keep the low-level insertion path for deliberately inconsistent
      // negative fixtures; the candidate capture path below supplies its data.
      async function reserveWithin(tx, input) {
        const inserted = await tx.$executeRaw`
          INSERT INTO fixture_receipt_reservations
            (operation_id, object_key, actor_id, intent_id, evidence_id,
             evidence_version, intent_amount, intent_currency, intent_type,
             intent_lead_id, intent_provider, intent_provider_ref, intent_reference,
             intent_idempotency_key, intent_revision, review_task_id, owner_attestation_id, digest, size_bytes)
          VALUES (${input.operation_id}, ${input.object_key}, ${input.actor_id},
            ${input.intent_id}, ${input.evidence_id}, ${input.evidence_version},
            ${input.intent_amount}::double precision, ${input.intent_currency},
            ${input.intent_type}, ${input.intent_lead_id},
            ${input.intent_provider}, ${input.intent_provider_ref}, ${input.intent_reference},
            ${input.intent_idempotency_key}, ${input.intent_revision}::bigint, ${input.review_task_id},
            ${input.owner_attestation_id}, ${input.digest}, ${input.size_bytes}::integer)
          ON CONFLICT DO NOTHING
        `;
        const [row] = await tx.$queryRaw`
          SELECT * FROM fixture_receipt_reservations
          WHERE operation_id = ${input.operation_id}
        `;
        // An exact operation may replay. Otherwise classify the conflicting
        // immutable binding, prioritizing object collision if both match.
        if (!row) {
          const [object] = await tx.$queryRaw`
            SELECT operation_id FROM fixture_receipt_reservations
            WHERE object_key = ${input.object_key}
          `;
          if (object) throw new Error("FIXTURE_OBJECT_KEY_CONFLICT");
          const [version] = await tx.$queryRaw`
            SELECT operation_id FROM fixture_receipt_reservations
            WHERE evidence_id = ${input.evidence_id}
              AND evidence_version = ${input.evidence_version}
          `;
          if (version) throw new Error("FIXTURE_EVIDENCE_VERSION_CONFLICT");
          throw new Error("FIXTURE_RESERVATION_MISSING");
        }
        checkReservation(row, input);
        return { replay: inserted === 0 };
      }

      // The synthetic measurement is assumed verified before this transaction.
      // Never hold a payment intent lock while waiting for its evidence row.
      // Existing review/submit writers do not acquire a reservation lock.
      async function finalize(client, input, failBeforeCommit = false, hooks = {}) {
        return client.$transaction(async tx => {
          await lockPrincipalAccess(tx, hooks);
          const [row] = await tx.$queryRaw`
            SELECT * FROM fixture_receipt_reservations
            WHERE operation_id = ${input.operation_id} FOR UPDATE
          `;
          checkReservation(row, input);
          await assertOwnerBinding(tx, hooks.principal, row);
          if (row.committed_at) {
            if (hooks.beforeResult) await hooks.beforeResult(tx, { replay: true });
            return { replay: true, committedAt: row.committed_at };
          }

          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          const [evidence] = await tx.$queryRaw`
            SELECT payment_intent_id, submitted_at, review_status, file_url
            FROM payment_evidence WHERE id = ${input.evidence_id} FOR UPDATE
          `;
          if (!evidence || evidence.payment_intent_id !== input.intent_id ||
              evidence.submitted_at.getTime() !== input.evidence_version.getTime() ||
              !["SUBMITTED", "UNDER_REVIEW"].includes(evidence.review_status)) {
            throw new Error("FIXTURE_EVIDENCE_CHANGED");
          }
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
          if (hooks.beforeTask) await hooks.beforeTask(tx);
          // Match the service lock order: evidence -> review task -> intent.
          const tasks = await tx.$queryRaw`
            SELECT id, payload FROM human_review_tasks
            WHERE type = 'PAYMENT_VERIFICATION' AND entity_type = 'PaymentEvidence'
              AND entity_id = ${input.evidence_id} AND status = 'PENDING'
            ORDER BY id FOR UPDATE
          `;
          if (tasks.length !== 1 || tasks[0].id !== row.review_task_id) {
            throw new Error("FIXTURE_REVIEW_TASK_CHANGED");
          }
          if (hooks.afterTask) await hooks.afterTask(tx);
          if (hooks.beforeIntent) await hooks.beforeIntent(tx);
          const [intent] = await tx.$queryRaw`
            SELECT status, amount, currency, type, lead_id, provider, provider_ref,
              reference, idempotency_key, fixture_financial_revision
            FROM payment_intents WHERE id = ${input.intent_id} FOR UPDATE
          `;
          if (!intent || intent.status !== "UNDER_REVIEW") {
            throw new Error("FIXTURE_INTENT_CHANGED");
          }
          // Compare the immutable reservation snapshot under the parent lock.
          // Do not trust a replacement tuple supplied with a retry.
          if (intent.amount !== row.intent_amount ||
              intent.currency !== row.intent_currency ||
              intent.type !== row.intent_type ||
              intent.lead_id !== row.intent_lead_id) {
            throw new Error("FIXTURE_FINANCIAL_TERMS_CHANGED");
          }
          if (intent.provider !== row.intent_provider ||
              intent.provider_ref !== row.intent_provider_ref ||
              intent.reference !== row.intent_reference ||
              intent.idempotency_key !== row.intent_idempotency_key) {
            throw new Error("FIXTURE_PAYMENT_IDENTITY_CHANGED");
          }
          if (intent.fixture_financial_revision !== row.intent_revision) {
            throw new Error("FIXTURE_FINANCIAL_REVISION_CHANGED");
          }
          const expectedSnapshot = {
            paymentIntentId: row.intent_id, fileUrl: evidence.file_url,
            amount: row.intent_amount, currency: row.intent_currency,
            type: row.intent_type, leadId: row.intent_lead_id,
            submittedAt: row.evidence_version.toISOString(),
          };
          if (!require("node:util").isDeepStrictEqual(tasks[0].payload, expectedSnapshot)) {
            throw new Error("FIXTURE_REVIEW_SNAPSHOT_CHANGED");
          }
          await assertOwnerBinding(tx, hooks.principal, row);
          if (hooks.afterIntent) await hooks.afterIntent(tx);
          const [committed] = await tx.$queryRaw`
            UPDATE fixture_receipt_reservations SET committed_at = CURRENT_TIMESTAMP
            WHERE operation_id = ${input.operation_id} AND committed_at IS NULL
            RETURNING committed_at
          `;
          assert.ok(committed);
          if (hooks.beforeResult) await hooks.beforeResult(tx, { replay: false });
          if (failBeforeCommit) throw new Error("FIXTURE_BEFORE_COMMIT");
          return { replay: false, committedAt: committed.committed_at };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      }

      const receiptPayment = await payment(await lead());
      const reservation = await reservationFor(receiptPayment);
      const reserved = await Promise.all([reserve(first, reservation), reserve(second, reservation)]);
      assert.deepEqual(reserved.map(row => row.replay).sort(), [false, true]);
      await assert.rejects(reserve(first, { ...reservation, actor_id: "other-actor" }),
        /FIXTURE_RESERVATION_CONFLICT/);
      await assert.rejects(reserve(first, { ...reservation, operation_id: randomUUID() }),
        /FIXTURE_OBJECT_KEY_CONFLICT/);
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "1");

      await assert.rejects(finalize(first, reservation, true), /FIXTURE_BEFORE_COMMIT/);
      const [rolledBack] = await second.$queryRaw`
        SELECT committed_at FROM fixture_receipt_reservations
        WHERE operation_id = ${reservation.operation_id}
      `;
      assert.equal(rolledBack.committed_at, null);
      const finalized = await Promise.all([
        finalize(first, reservation), finalize(second, reservation),
      ]);
      assert.deepEqual(finalized.map(row => row.replay).sort(), [false, true]);
      assert.equal(finalized[0].committedAt.getTime(), finalized[1].committedAt.getTime());
      const replay = await finalize(second, reservation);
      assert.equal(replay.replay, true);
      assert.equal(replay.committedAt.getTime(), finalized[0].committedAt.getTime());
      await assert.rejects(finalize(first, { ...reservation, digest: "b".repeat(64) }),
        /FIXTURE_RESERVATION_CONFLICT/);
      assert.equal((await first.paymentIntent.findUniqueOrThrow({
        where: { id: receiptPayment.intent.id },
      })).status, "UNDER_REVIEW");
      assert.equal(await first.paymentVerification.count({
        where: { paymentIntentId: receiptPayment.intent.id },
      }), 0);

      const stalePayment = await payment(await lead());
      const competing = [await reservationFor(stalePayment), await reservationFor(stalePayment)];
      assert.notEqual(competing[0].operation_id, competing[1].operation_id);
      assert.notEqual(competing[0].object_key, competing[1].object_key);
      const outcomes = await Promise.allSettled([
        reserve(first, competing[0]), reserve(second, competing[1]),
      ]);
      const winner = outcomes.findIndex(result => result.status === "fulfilled");
      assert.notEqual(winner, -1);
      assert.deepEqual(outcomes[winner].value, { replay: false });
      const loser = outcomes[1 - winner];
      assert.equal(loser.status, "rejected");
      assert.equal(loser.reason.message, "FIXTURE_EVIDENCE_VERSION_CONFLICT");
      const staleReservation = competing[winner];
      assert.deepEqual(await reserve(second, staleReservation), { replay: true });
      await assert.rejects(reserve(first, competing[1 - winner]),
        /FIXTURE_EVIDENCE_VERSION_CONFLICT/);
      const [bound] = await second.$queryRaw`
        SELECT * FROM fixture_receipt_reservations
        WHERE evidence_id = ${staleReservation.evidence_id}
          AND evidence_version = ${staleReservation.evidence_version}
      `;
      checkReservation(bound, staleReservation);
      assert.equal(bound.committed_at, null);
      await assert.rejects(reserve(first, {
        ...(await reservationFor(stalePayment)), object_key: reservation.object_key,
      }), /FIXTURE_OBJECT_KEY_CONFLICT/);
      const replacement = await service.submitEvidence({
        paymentIntentId: stalePayment.intent.id,
        fileUrl: "https://fixture.invalid/replacement",
        submittedBy: "fixture-submitter",
      });
      await assert.rejects(finalize(second, staleReservation), /FIXTURE_EVIDENCE_CHANGED/);
      assert.equal(replacement.id, staleReservation.evidence_id);
      assert.ok(replacement.submittedAt > staleReservation.evidence_version);
      const replacementReservation = await reservationFor({ intent: stalePayment.intent, evidence: replacement });
      assert.deepEqual(await reserve(first, replacementReservation), { replay: false });
      const historical = await second.$queryRaw`
        SELECT * FROM fixture_receipt_reservations
        WHERE evidence_id = ${staleReservation.evidence_id}
        ORDER BY evidence_version
      `;
      assert.equal(historical.length, 2);
      checkReservation(historical[0], staleReservation);
      checkReservation(historical[1], replacementReservation);
      assert.equal(historical[0].committed_at, null);
      assert.equal(historical[1].committed_at, null);
      console.log("PASS fixture receipt evidence version: concurrent unique binding, replay and preserved history");
      const terminalPayment = await payment(await lead());
      const terminalReservation = await reservationFor(terminalPayment);
      await reserve(first, terminalReservation);
      await service.reviewEvidence(decision(terminalPayment, "PAYMENT_CONFIRMED", "fixture-reviewer"));
      await assert.rejects(finalize(second, terminalReservation), /FIXTURE_EVIDENCE_CHANGED/);
      await verifyPayment(terminalPayment, "PAYMENT_CONFIRMED");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "4");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "1");
      console.log("PASS fixture receipt reservation: uniqueness, rollback, concurrent finalization and stale evidence");

      // Gate only the real evidence-row write, not the service's predicates,
      // transaction, or subsequent financial writes.
      function writerWithHooks(client, hooks) {
        return new PaymentEvidenceService({
          paymentEvidence: client.paymentEvidence,
          $transaction(callback, options) {
            return client.$transaction(tx => callback({
              paymentIntent: tx.paymentIntent,
              paymentEvidence: {
                findFirst: tx.paymentEvidence.findFirst.bind(tx.paymentEvidence),
                findUnique: tx.paymentEvidence.findUnique.bind(tx.paymentEvidence),
                findUniqueOrThrow: tx.paymentEvidence.findUniqueOrThrow.bind(tx.paymentEvidence),
                async updateMany(args) {
                  if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
                  const result = await tx.paymentEvidence.updateMany(args);
                  if (hooks.afterEvidence) {
                    assert.equal(result.count, 1);
                    await hooks.afterEvidence(tx);
                  }
                  return result;
                },
              },
              humanReviewTask: tx.humanReviewTask,
              paymentVerification: tx.paymentVerification,
              lead: tx.lead,
              commission: tx.commission,
              referralAttribution: tx.referralAttribution,
            }), options);
          },
        }, {});
      }

      async function backendPid(tx) {
        const [{ pid }] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
        assert.ok(Number.isSafeInteger(pid) && pid > 0);
        return pid;
      }

      // Observe a real PostgreSQL wait-for edge before releasing the holder.
      // Bound the observation, do not extend service transaction timeouts.
      async function raceOnRow(startHolder, startWaiter) {
        let entered, release, attempting;
        const held = new Promise(resolve => { entered = resolve; });
        const resume = new Promise(resolve => { release = resolve; });
        const attempted = new Promise(resolve => { attempting = resolve; });
        const settle = promise => Promise.allSettled([promise]).then(([result]) => result);
        const holder = settle(startHolder({
          async afterEvidence(tx) {
            entered(await backendPid(tx));
            await resume;
          },
        }));
        let waiter;
        try {
          const holderPid = await Promise.race([
            held,
            holder.then(result => { throw new Error("FIXTURE_HOLDER_EXITED_BEFORE_GATE", { cause: result.reason }); }),
          ]);
          waiter = settle(startWaiter({
            async beforeEvidence(tx) { attempting(await backendPid(tx)); },
          }));
          const waiterPid = await Promise.race([
            attempted,
            waiter.then(result => { throw new Error("FIXTURE_WAITER_EXITED_BEFORE_GATE", { cause: result.reason }); }),
          ]);
          assert.notEqual(holderPid, waiterPid);
          const deadline = Date.now() + 2500;
          let observed = false;
          do {
            observed = await sql("SELECT " + holderPid + " = ANY(pg_blocking_pids(" + waiterPid + "))") === "t";
            if (observed) break;
            await delay(30);
          } while (Date.now() < deadline);
          assert.ok(observed, "FIXTURE_ROW_LOCK_WAIT_NOT_OBSERVED");
        } finally {
          release();
          await holder;
          if (waiter) await waiter;
        }
        return [await holder, await waiter];
      }

      for (const kind of ["submit", "review"]) {
        for (const writerFirst of [true, false]) {
          const raceLead = await lead();
          const racePayment = await payment(raceLead);
          const raceReservation = await reservationFor(racePayment);
          await reserve(first, raceReservation);
          const runWriter = hooks => {
            const writer = writerWithHooks(first, hooks);
            return kind === "submit"
              ? writer.submitEvidence(resubmit(racePayment))
              : writer.reviewEvidence(decision(racePayment, "PAYMENT_CONFIRMED", "fixture-race-reviewer"));
          };
          const runFinalizer = hooks => finalize(second, raceReservation, false, hooks);
          const [holder, waiter] = await (writerFirst
            ? raceOnRow(runWriter, runFinalizer)
            : raceOnRow(runFinalizer, runWriter));
          const [writerResult, finalizerResult] = writerFirst ? [holder, waiter] : [waiter, holder];
          assert.equal(writerResult.status, "fulfilled");
          const [stored] = await first.$queryRaw`
            SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${raceReservation.operation_id}
          `;
          checkReservation(stored, raceReservation);
          if (writerFirst) {
            assert.equal(finalizerResult.status, "rejected");
            assert.equal(finalizerResult.reason.message, "FIXTURE_EVIDENCE_CHANGED");
            assert.equal(stored.committed_at, null);
          } else {
            assert.equal(finalizerResult.status, "fulfilled");
            assert.equal(finalizerResult.value.replay, false);
            assert.equal(stored.committed_at.getTime(), finalizerResult.value.committedAt.getTime());
            // Historical commit replay is not a fresh authorization or review.
            assert.deepEqual(await finalize(second, raceReservation),
              { replay: true, committedAt: stored.committed_at });
          }
          if (kind === "review") {
            await verifyPayment(racePayment, "PAYMENT_CONFIRMED");
            await verifyCommission(raceLead, 1);
          } else {
            const current = await first.paymentIntent.findUniqueOrThrow({
              where: { id: racePayment.intent.id },
              include: { paymentEvidence: true, paymentVerification: true },
            });
            assert.equal(current.status, "UNDER_REVIEW");
            assert.equal(current.paymentVerification, null);
            assert.equal(current.paymentEvidence.reviewStatus, "SUBMITTED");
            assert.ok(current.paymentEvidence.submittedAt > raceReservation.evidence_version);
            assert.equal(current.paymentEvidence.fileUrl, resubmit(racePayment).fileUrl);
            const tasks = await first.humanReviewTask.findMany({
              where: { entityId: racePayment.evidence.id, entityType: "PaymentEvidence" },
            });
            assert.equal(tasks.length, 1);
            assert.equal(tasks[0].status, "PENDING");
            assert.equal(tasks[0].payload.submittedAt, current.paymentEvidence.submittedAt.toISOString());
            assert.equal(tasks[0].payload.fileUrl, current.paymentEvidence.fileUrl);
            await verifyCommission(raceLead, 0);
          }
          console.log("PASS fixture receipt actual writer lock race: " + kind + " " +
            (writerFirst ? "writer-first" : "finalizer-first"));
        }
      }
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "8");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "3");

      // Use synthetic mutations, not an approved runtime terms-edit endpoint.
      // Snapshot the actual persisted fixture records, including nullable lead.
      async function financialSnapshot(payment) {
        const intent = await first.paymentIntent.findUniqueOrThrow({
          where: { id: payment.intent.id },
          include: { paymentEvidence: true, paymentVerification: true },
        });
        const tasks = await first.humanReviewTask.findMany({
          where: { entityId: payment.evidence.id, entityType: "PaymentEvidence" },
          orderBy: { id: "asc" },
        });
        return { intent, tasks };
      }

      const anotherLead = await lead();
      for (const [field, bindingField, value] of [
        ["amount", "intent_amount", 1001],
        ["currency", "intent_currency", "USD"],
        ["type", "intent_type", "DRIVER_SUBSCRIPTION"],
        ["leadId", "intent_lead_id", anotherLead.id],
        ["leadId", "intent_lead_id", null],
      ]) {
        const termsLead = await lead();
        const termsPayment = await payment(termsLead);
        const termsReservation = await reservationFor(termsPayment);
        await reserve(first, termsReservation);
        await second.paymentIntent.update({
          where: { id: termsPayment.intent.id }, data: { [field]: value },
        });
        const changed = await financialSnapshot(termsPayment);
        assert.equal(changed.intent[field], value);
        assert.equal(changed.intent.status, "UNDER_REVIEW");
        assert.equal(changed.intent.paymentEvidence.submittedAt.getTime(),
          termsReservation.evidence_version.getTime());
        const altered = { ...termsReservation, [bindingField]: value };
        await assert.rejects(reserve(first, altered), /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(finalize(second, altered), /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(finalize(second, termsReservation), /FIXTURE_FINANCIAL_TERMS_CHANGED/);
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${termsReservation.operation_id}
        `;
        checkReservation(stored, termsReservation);
        assert.equal(stored.committed_at, null);
        assert.deepEqual(await financialSnapshot(termsPayment), changed);
        await verifyCommission(termsLead, 0);
        await verifyCommission(anotherLead, 0);
      }

      // A legitimate lead-less intent retains a null binding; NULL must not
      // compare equal to a subsequently assigned lead.
      for (const assignLead of [false, true]) {
        const leadlessIntent = await first.paymentIntent.create({ data: {
          type: "ADVERTISER_CAMPAIGN", amount: 1000, reference: randomUUID(),
          idempotencyKey: randomUUID(), status: "PENDING",
        } });
        const leadlessEvidence = await service.submitEvidence({
          paymentIntentId: leadlessIntent.id, fileUrl: "https://fixture.invalid/leadless",
          submittedBy: "fixture-submitter",
        });
        const leadlessPayment = { intent: leadlessIntent, evidence: leadlessEvidence };
        const leadlessReservation = await reservationFor(leadlessPayment);
        assert.equal(leadlessReservation.intent_lead_id, null);
        await reserve(first, leadlessReservation);
        if (assignLead) {
          await second.paymentIntent.update({
            where: { id: leadlessIntent.id }, data: { leadId: anotherLead.id },
          });
        }
        const leadlessBefore = await financialSnapshot(leadlessPayment);
        if (assignLead) {
          await assert.rejects(finalize(second, leadlessReservation), /FIXTURE_FINANCIAL_TERMS_CHANGED/);
        } else {
          const leadlessCommitted = await finalize(second, leadlessReservation);
          assert.equal(leadlessCommitted.replay, false);
        }
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${leadlessReservation.operation_id}
        `;
        checkReservation(stored, leadlessReservation);
        assert.equal(stored.committed_at === null, assignLead);
        assert.deepEqual(await financialSnapshot(leadlessPayment), leadlessBefore);
        await assert.rejects(finalize(second, {
          ...leadlessReservation, intent_lead_id: anotherLead.id,
        }), /FIXTURE_RESERVATION_CONFLICT/);
        await verifyCommission(anotherLead, 0);
      }

      // A terms writer that holds the intent lock commits before the finalizer
      // reads it; require a real PostgreSQL wait-for edge, not a sleep.
      for (const writerFirst of [true, false]) {
        const termsLead = await lead();
        const termsPayment = await payment(termsLead);
        const termsReservation = await reservationFor(termsPayment);
        await reserve(first, termsReservation);
        const runTermsWriter = hooks => first.$transaction(async tx => {
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          await tx.paymentIntent.update({
            where: { id: termsPayment.intent.id }, data: { amount: 1001 },
          });
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        const runTermsFinalizer = hooks => finalize(second, termsReservation, false, {
          beforeIntent: hooks.beforeEvidence,
          afterIntent: hooks.afterEvidence,
        });
        const [holder, waiter] = await (writerFirst
          ? raceOnRow(runTermsWriter, runTermsFinalizer)
          : raceOnRow(runTermsFinalizer, runTermsWriter));
        const [writerResult, finalizerResult] = writerFirst ? [holder, waiter] : [waiter, holder];
        assert.equal(writerResult.status, "fulfilled");
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${termsReservation.operation_id}
        `;
        checkReservation(stored, termsReservation);
        if (writerFirst) {
          assert.equal(finalizerResult.status, "rejected");
          assert.equal(finalizerResult.reason.message, "FIXTURE_FINANCIAL_TERMS_CHANGED");
          assert.equal(stored.committed_at, null);
        } else {
          assert.equal(finalizerResult.status, "fulfilled");
          assert.equal(finalizerResult.value.replay, false);
          assert.equal(stored.committed_at.getTime(), finalizerResult.value.committedAt.getTime());
          assert.deepEqual(await finalize(second, termsReservation),
            { replay: true, committedAt: stored.committed_at });
        }
        const current = await financialSnapshot(termsPayment);
        assert.equal(current.intent.amount, 1001);
        assert.equal(current.intent.status, "UNDER_REVIEW");
        assert.equal(current.intent.paymentVerification, null);
        assert.equal(current.intent.paymentEvidence.submittedAt.getTime(),
          termsReservation.evidence_version.getTime());
        assert.equal(current.tasks.length, 1);
        assert.equal(current.tasks[0].status, "PENDING");
        assert.equal(current.tasks[0].payload.amount, 1000);
        await verifyCommission(termsLead, 0);
      }
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "17");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "5");
      console.log("PASS fixture receipt financial terms CAS: immutable tuple, nullable lead and actual intent lock races");

      async function readRevision(client, intentId) {
        const [row] = await client.$queryRaw`
          SELECT fixture_financial_revision FROM payment_intents WHERE id = ${intentId}
        `;
        return row.fixture_financial_revision;
      }
      async function assertRevisionRejected(payment, reservation) {
        const before = await financialSnapshot(payment);
        await assert.rejects(finalize(second, reservation), /FIXTURE_FINANCIAL_REVISION_CHANGED/);
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${reservation.operation_id}
        `;
        checkReservation(stored, reservation);
        assert.equal(stored.committed_at, null);
        assert.deepEqual(await financialSnapshot(payment), before);
      }

      // A->B->A across committed writes, for every protected term.
      for (const [field, value] of [
        ["amount", 2000], ["currency", "USD"],
        ["type", "DRIVER_SUBSCRIPTION"], ["leadId", anotherLead.id], ["leadId", null],
      ]) {
        const abaLead = await lead();
        const abaPayment = await payment(abaLead);
        const binding = await reservationFor(abaPayment);
        assert.equal(binding.intent_revision, 0n);
        await reserve(first, binding);
        const original = abaPayment.intent[field];
        const where = { id: abaPayment.intent.id };
        await second.paymentIntent.update({ where, data: { [field]: value } });
        assert.equal(await readRevision(first, where.id), 1n);
        await second.paymentIntent.update({ where, data: { [field]: original } });
        assert.equal(await readRevision(first, where.id), 2n);
        const fresh = await reservationFor(abaPayment);
        for (const key of ["intent_amount", "intent_currency", "intent_type", "intent_lead_id"]) {
          assert.deepEqual(fresh[key], binding[key]);
        }
        assert.equal(fresh.intent_revision, 2n);
        await assertRevisionRejected(abaPayment, binding);
        const altered = { ...binding, intent_revision: fresh.intent_revision };
        await assert.rejects(reserve(first, altered), /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(finalize(second, altered), /FIXTURE_RESERVATION_CONFLICT/);
        await verifyCommission(abaLead, 0);
      }

      // Uncommitted changes roll back with the revision. No-op and unrelated
      // metadata changes must not invalidate an otherwise current binding.
      const rollbackLead = await lead();
      const rollbackPayment = await payment(rollbackLead);
      const rollbackBinding = await reservationFor(rollbackPayment);
      const rollbackWhere = { id: rollbackPayment.intent.id };
      await reserve(first, rollbackBinding);
      await assert.rejects(second.$transaction(async tx => {
        await tx.paymentIntent.update({ where: rollbackWhere, data: { amount: 2000 } });
        assert.equal(await readRevision(tx, rollbackWhere.id), 1n);
        throw new Error("FIXTURE_ROLLBACK_REVISION");
      }), /FIXTURE_ROLLBACK_REVISION/);
      assert.equal(await readRevision(first, rollbackWhere.id), 0n);
      await second.paymentIntent.update({
        where: rollbackWhere, data: { amount: rollbackBinding.intent_amount, metadata: { fixture: true } },
      });
      assert.equal(await readRevision(first, rollbackWhere.id), 0n);
      const unchanged = await financialSnapshot(rollbackPayment);
      assert.equal((await finalize(second, rollbackBinding)).replay, false);
      assert.deepEqual(await financialSnapshot(rollbackPayment), unchanged);
      await verifyCommission(rollbackLead, 0);

      // A concurrent transaction performs both writes before commit; the
      // waiter must see the advanced revision even when the tuple is equal.
      for (const writerFirst of [true, false]) {
        const abaLead = await lead();
        const abaPayment = await payment(abaLead);
        const binding = await reservationFor(abaPayment);
        await reserve(first, binding);
        const where = { id: abaPayment.intent.id };
        const runWriter = hooks => first.$transaction(async tx => {
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          await tx.paymentIntent.update({ where, data: { amount: 2000 } });
          await tx.paymentIntent.update({ where, data: { amount: binding.intent_amount } });
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        const runFinalizer = hooks => finalize(second, binding, false, {
          beforeIntent: hooks.beforeEvidence, afterIntent: hooks.afterEvidence,
        });
        const [holder, waiter] = await (writerFirst
          ? raceOnRow(runWriter, runFinalizer)
          : raceOnRow(runFinalizer, runWriter));
        const [writerResult, result] = writerFirst ? [holder, waiter] : [waiter, holder];
        assert.equal(writerResult.status, "fulfilled");
        assert.equal(await readRevision(first, where.id), 2n);
        if (writerFirst) {
          assert.equal(result.status, "rejected");
          assert.equal(result.reason.message, "FIXTURE_FINANCIAL_REVISION_CHANGED");
          await assertRevisionRejected(abaPayment, binding);
        } else {
          assert.equal(result.status, "fulfilled");
          assert.equal(result.value.replay, false);
          assert.deepEqual(await finalize(second, binding),
            { replay: true, committedAt: result.value.committedAt });
        }
        // Even direct SQL must not let an ordinary writer reset the revision.
        await assert.rejects(second.$executeRaw`
          UPDATE payment_intents SET fixture_financial_revision = 0 WHERE id = ${where.id}
        `, /FIXTURE_REVISION_WRITE_FORBIDDEN/);
        assert.equal(await readRevision(first, where.id), 2n);
        const current = await financialSnapshot(abaPayment);
        assert.equal(current.intent.amount, binding.intent_amount);
        assert.equal(current.intent.status, "UNDER_REVIEW");
        assert.equal(current.intent.paymentVerification, null);
        assert.equal(current.intent.paymentEvidence.submittedAt.getTime(), binding.evidence_version.getTime());
        assert.equal(current.tasks.length, 1);
        assert.equal(current.tasks[0].status, "PENDING");
        await verifyCommission(abaLead, 0);
      }
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "25");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "7");
      console.log("PASS fixture receipt financial revision: ABA, rollback, no-op, reset denial and actual intent lock races");

      // Existing inconsistent tasks must fail closed, even before introducing
      // a fixture-only uniqueness guard.
      for (const mismatch of ["missing", "resolved", "replacement", "duplicate",
        "fileUrl", "submittedAt", "amount", "currency", "type", "leadId",
        "paymentIntentId", "extra", "null"]) {
        const taskLead = await lead();
        const taskPayment = await payment(taskLead);
        const binding = await reservationFor(taskPayment);
        await reserve(first, binding);
        const where = { id: binding.review_task_id };
        const original = await first.humanReviewTask.findUniqueOrThrow({ where });
        const copy = {
          type: original.type, entityType: original.entityType,
          entityId: original.entityId, status: "PENDING", payload: original.payload,
        };
        let duplicateId;
        if (mismatch === "missing" || mismatch === "replacement") {
          await second.humanReviewTask.delete({ where });
          if (mismatch === "replacement") await second.humanReviewTask.create({ data: copy });
        } else if (mismatch === "resolved") {
          await second.humanReviewTask.update({ where, data: { status: "APPROVED" } });
        } else if (mismatch === "duplicate") {
          const duplicate = await second.humanReviewTask.create({ data: copy });
          duplicateId = duplicate.id;
        } else {
          await second.humanReviewTask.update({ where, data: {
            payload: mismatch === "null" ? Prisma.DbNull : { ...original.payload, [mismatch]: "stale" },
          } });
        }
        const before = await financialSnapshot(taskPayment);
        const taskError = ["missing", "resolved", "replacement", "duplicate"].includes(mismatch)
          ? /FIXTURE_REVIEW_TASK_CHANGED/ : /FIXTURE_REVIEW_SNAPSHOT_CHANGED/;
        await assert.rejects(finalize(second, binding), taskError);
        await assert.rejects(reserve(first, { ...binding, review_task_id: randomUUID() }),
          /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(finalize(second, { ...binding, review_task_id: randomUUID() }),
          /FIXTURE_RESERVATION_CONFLICT/);
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${binding.operation_id}
        `;
        checkReservation(stored, binding);
        assert.equal(stored.committed_at, null);
        assert.deepEqual(await financialSnapshot(taskPayment), before);
        await verifyCommission(taskLead, 0);
        if (duplicateId) await second.humanReviewTask.delete({ where: { id: duplicateId } });
      }

      // A row lock alone cannot exclude a phantom INSERT. Install the
      // candidate index only after the intentional duplicate rehearsals.
      await sql(`CREATE UNIQUE INDEX fixture_one_pending_payment_review
        ON human_review_tasks (entity_id)
        WHERE type = 'PAYMENT_VERIFICATION' AND entity_type = 'PaymentEvidence'
          AND status = 'PENDING'`);
      const uniquePayment = await payment(await lead());
      const uniqueTask = await first.humanReviewTask.findFirstOrThrow({
        where: { entityId: uniquePayment.evidence.id, status: "PENDING" },
      });
      const uniqueData = {
        type: uniqueTask.type, entityType: uniqueTask.entityType,
        entityId: uniqueTask.entityId, payload: uniqueTask.payload, status: "PENDING",
      };
      await assert.rejects(second.humanReviewTask.create({ data: uniqueData }),
        error => error.code === "P2002");
      const historicalTask = await second.humanReviewTask.create({
        data: { ...uniqueData, status: "REJECTED" },
      });
      await assert.rejects(second.humanReviewTask.update({
        where: { id: historicalTask.id }, data: { status: "PENDING" },
      }), error => error.code === "P2002");
      await first.humanReviewTask.delete({ where: { id: uniqueTask.id } });
      const competingTasks = await Promise.allSettled([
        first.humanReviewTask.create({ data: uniqueData }),
        second.humanReviewTask.create({ data: uniqueData }),
      ]);
      assert.equal(competingTasks.filter(result => result.status === "fulfilled").length, 1);
      const [conflict] = competingTasks.filter(result => result.status === "rejected");
      assert.equal(conflict.reason.code, "P2002");
      assert.equal(await first.humanReviewTask.count({
        where: { entityId: uniqueTask.entityId, status: "PENDING" },
      }), 1);

      // Observe actual review-task row contention in both orders.
      for (const writerFirst of [true, false]) {
        const taskLead = await lead();
        const taskPayment = await payment(taskLead);
        const binding = await reservationFor(taskPayment);
        await reserve(first, binding);
        const where = { id: binding.review_task_id };
        const original = await first.humanReviewTask.findUniqueOrThrow({ where });
        const modified = { ...original.payload, fileUrl: "https://fixture.invalid/task-drift" };
        const runWriter = hooks => first.$transaction(async tx => {
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          await tx.humanReviewTask.update({ where, data: { payload: modified } });
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        const runFinalizer = hooks => finalize(second, binding, false, {
          beforeTask: hooks.beforeEvidence, afterTask: hooks.afterEvidence,
        });
        const [holder, waiter] = await (writerFirst
          ? raceOnRow(runWriter, runFinalizer)
          : raceOnRow(runFinalizer, runWriter));
        const [writerResult, result] = writerFirst ? [holder, waiter] : [waiter, holder];
        assert.equal(writerResult.status, "fulfilled");
        const [stored] = await first.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${binding.operation_id}
        `;
        checkReservation(stored, binding);
        if (writerFirst) {
          assert.equal(result.status, "rejected");
          assert.equal(result.reason.message, "FIXTURE_REVIEW_SNAPSHOT_CHANGED");
          assert.equal(stored.committed_at, null);
        } else {
          assert.equal(result.status, "fulfilled");
          assert.equal(result.value.replay, false);
          assert.equal(stored.committed_at.getTime(), result.value.committedAt.getTime());
          assert.deepEqual(await finalize(second, binding),
            { replay: true, committedAt: stored.committed_at });
        }
        const current = await financialSnapshot(taskPayment);
        assert.equal(current.intent.status, "UNDER_REVIEW");
        assert.equal(current.intent.paymentVerification, null);
        assert.equal(current.intent.paymentEvidence.submittedAt.getTime(), binding.evidence_version.getTime());
        assert.equal(current.tasks.length, 1);
        assert.equal(current.tasks[0].status, "PENDING");
        assert.deepEqual(current.tasks[0].payload, modified);
        await verifyCommission(taskLead, 0);
      }
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "40");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "8");
      console.log("PASS fixture receipt review task CAS: exact identity, canonical snapshot, unique pending and real task lock races");

      // Provider references can legitimately change on settlement. Bind the
      // pre-finalization values, not an immutable lifetime provider reference.
      // Synthetic mutations below do not authorize any runtime identity edit.
      for (const [field, key, initial, changedValue] of [
        ["provider", "intent_provider", null, "MANUAL_TRANSFER"],
        ["provider", "intent_provider", "MANUAL_TRANSFER", null],
        ["providerRef", "intent_provider_ref", null, "fixture-provider-ref"],
        ["providerRef", "intent_provider_ref", "fixture-initial-ref", null],
        ["reference", "intent_reference", undefined, randomUUID()],
        ["idempotencyKey", "intent_idempotency_key", undefined, randomUUID()],
      ]) {
        const identityLead = await lead();
        const identityPayment = await payment(identityLead);
        const where = { id: identityPayment.intent.id };
        if (initial !== undefined) {
          await first.paymentIntent.update({ where, data: { [field]: initial } });
        }
        const binding = await reservationFor(identityPayment);
        const original = binding[key];
        assert.notEqual(original, changedValue);
        await reserve(first, binding);
        await second.paymentIntent.update({ where, data: { [field]: changedValue } });
        assert.equal(await readRevision(first, where.id), binding.intent_revision + 1n);
        const drift = await financialSnapshot(identityPayment);
        assert.equal(drift.intent[field], changedValue);
        await assert.rejects(finalize(second, binding), /FIXTURE_PAYMENT_IDENTITY_CHANGED/);
        const tampered = { ...binding, [key]: changedValue };
        await assert.rejects(reserve(first, tampered), /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(finalize(second, tampered), /FIXTURE_RESERVATION_CONFLICT/);
        assert.deepEqual(await financialSnapshot(identityPayment), drift);
        await second.paymentIntent.update({ where, data: { [field]: original } });
        const restored = await reservationFor(identityPayment);
        assert.equal(restored[key], original);
        assert.equal(restored.intent_revision, binding.intent_revision + 2n);
        await assertRevisionRejected(identityPayment, binding);
        await verifyCommission(identityLead, 0);
      }

      // Exercise a real wait-for edge for identity ABA in either lock order.
      for (const writerFirst of [true, false]) {
        const identityLead = await lead();
        const identityPayment = await payment(identityLead);
        const binding = await reservationFor(identityPayment);
        await reserve(first, binding);
        const where = { id: identityPayment.intent.id };
        const runWriter = hooks => first.$transaction(async tx => {
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          await tx.paymentIntent.update({ where, data: { reference: randomUUID() } });
          await tx.paymentIntent.update({ where, data: { reference: binding.intent_reference } });
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        const runFinalizer = hooks => finalize(second, binding, false, {
          beforeIntent: hooks.beforeEvidence, afterIntent: hooks.afterEvidence,
        });
        const [holder, waiter] = await (writerFirst
          ? raceOnRow(runWriter, runFinalizer)
          : raceOnRow(runFinalizer, runWriter));
        const [writerResult, result] = writerFirst ? [holder, waiter] : [waiter, holder];
        assert.equal(writerResult.status, "fulfilled");
        assert.equal(await readRevision(first, where.id), binding.intent_revision + 2n);
        if (writerFirst) {
          assert.equal(result.status, "rejected");
          assert.equal(result.reason.message, "FIXTURE_FINANCIAL_REVISION_CHANGED");
          await assertRevisionRejected(identityPayment, binding);
        } else {
          assert.equal(result.status, "fulfilled");
          assert.equal(result.value.replay, false);
          assert.deepEqual(await finalize(second, binding),
            { replay: true, committedAt: result.value.committedAt });
        }
        const current = await financialSnapshot(identityPayment);
        assert.equal(current.intent.reference, binding.intent_reference);
        assert.equal(current.intent.status, "UNDER_REVIEW");
        assert.equal(current.intent.paymentVerification, null);
        assert.equal(current.intent.paymentEvidence.submittedAt.getTime(), binding.evidence_version.getTime());
        assert.equal(current.tasks.length, 1);
        assert.equal(current.tasks[0].status, "PENDING");
        await verifyCommission(identityLead, 0);
      }

      // The real manual review replaces providerRef when it settles. This
      // must not invalidate a historical commit or create another payment.
      const settlementLead = await lead();
      const settlementPayment = await payment(settlementLead);
      const settlementBinding = await reservationFor(settlementPayment);
      await reserve(first, settlementBinding);
      const settledReservation = await finalize(second, settlementBinding);
      await service.reviewEvidence(decision(settlementPayment, "PAYMENT_CONFIRMED", "fixture-reviewer"));
      const settlement = await financialSnapshot(settlementPayment);
      assert.notEqual(settlement.intent.providerRef, settlementBinding.intent_provider_ref);
      assert.equal(await readRevision(first, settlementPayment.intent.id), settlementBinding.intent_revision + 1n);
      assert.deepEqual(await finalize(second, settlementBinding),
        { replay: true, committedAt: settledReservation.committedAt });
      assert.deepEqual(await financialSnapshot(settlementPayment), settlement);
      await verifyPayment(settlementPayment, "PAYMENT_CONFIRMED");
      await verifyCommission(settlementLead, 1);
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "49");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "10");
      console.log("PASS fixture receipt payment identity: provider, reference, idempotency, ABA and settlement replay");

      // The request is a server-issued synthetic reservation identity with
      // an expected evidence version. Actor and byte provenance remain fixtures.
      function captureRequest(payment) {
        return {
          operation_id: randomUUID(), object_key: createReceiptObjectIdentity().key,
          actor_id: "fixture-operator", intent_id: payment.intent.id,
          evidence_id: payment.evidence.id, evidence_version: payment.evidence.submittedAt,
          digest: digest.sha256, size_bytes: digest.size,
        };
      }

      async function capturedReplay(tx, request) {
        const [existing] = await tx.$queryRaw`
          SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${request.operation_id}
        `;
        if (!existing) return null;
        for (const key of ["operation_id", "object_key", "actor_id", "intent_id",
          "evidence_id", "evidence_version", "digest", "size_bytes"]) {
          if (!require("node:util").isDeepStrictEqual(existing[key], request[key])) {
            throw new Error("FIXTURE_RESERVATION_CONFLICT");
          }
        }
        const { committed_at, ...binding } = existing;
        return { replay: true, binding };
      }

      async function captureAndReserve(client, request, hooks = {}, failBeforeCommit = false) {
        return client.$transaction(async tx => {
          // Do not lock a reservation after acquiring evidence: finalization
          // acquires the reservation first. A historical read is sufficient.
          const owned = hooks.principal || request.actor_id !== "fixture-operator";
          await lockPrincipalAccess(tx, hooks);
          if (owned) await authorizeOwner(tx, hooks.principal, request);
          else await assertNoAttestedOwner(tx, request.intent_id);
          const prior = await capturedReplay(tx, request);
          if (prior) {
            await assertOwnerBinding(tx, hooks.principal, prior.binding);
            if (hooks.beforeResult) await hooks.beforeResult(tx);
            return prior;
          }
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          // NO KEY UPDATE conflicts with real evidence writers but permits
          // FK key-share checks from the low-level reservation insert.
          const [evidence] = await tx.$queryRaw`
            SELECT payment_intent_id, submitted_at, review_status, file_url
            FROM payment_evidence WHERE id = ${request.evidence_id} FOR NO KEY UPDATE
          `;
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
          // Another capture of this operation could have committed while
          // this transaction was waiting for the evidence row.
          const concurrent = await capturedReplay(tx, request);
          if (concurrent) {
            await assertOwnerBinding(tx, hooks.principal, concurrent.binding);
            if (hooks.beforeResult) await hooks.beforeResult(tx);
            return concurrent;
          }
          if (!evidence || evidence.payment_intent_id !== request.intent_id ||
              evidence.submitted_at.getTime() !== request.evidence_version.getTime() ||
              !["SUBMITTED", "UNDER_REVIEW"].includes(evidence.review_status)) {
            throw new Error("FIXTURE_CAPTURE_EVIDENCE_CHANGED");
          }
          const tasks = await tx.$queryRaw`
            SELECT id, payload FROM human_review_tasks
            WHERE type = 'PAYMENT_VERIFICATION' AND entity_type = 'PaymentEvidence'
              AND entity_id = ${request.evidence_id} AND status = 'PENDING'
            ORDER BY id FOR UPDATE
          `;
          if (tasks.length !== 1) throw new Error("FIXTURE_CAPTURE_TASK_CHANGED");
          const [intent] = await tx.$queryRaw`
            SELECT status, amount, currency, type, lead_id, provider, provider_ref,
              reference, idempotency_key, fixture_financial_revision
            FROM payment_intents WHERE id = ${request.intent_id} FOR NO KEY UPDATE
          `;
          if (!intent || intent.status !== "UNDER_REVIEW") {
            throw new Error("FIXTURE_CAPTURE_INTENT_CHANGED");
          }
          const expected = {
            paymentIntentId: request.intent_id, fileUrl: evidence.file_url,
            amount: intent.amount, currency: intent.currency, type: intent.type,
            leadId: intent.lead_id, submittedAt: evidence.submitted_at.toISOString(),
          };
          if (!require("node:util").isDeepStrictEqual(tasks[0].payload, expected)) {
            throw new Error("FIXTURE_CAPTURE_SNAPSHOT_CHANGED");
          }
          const binding = {
            ...request,
            evidence_version: evidence.submitted_at,
            intent_amount: intent.amount, intent_currency: intent.currency,
            intent_type: intent.type, intent_lead_id: intent.lead_id,
            intent_provider: intent.provider, intent_provider_ref: intent.provider_ref,
            intent_reference: intent.reference, intent_idempotency_key: intent.idempotency_key,
            intent_revision: intent.fixture_financial_revision, review_task_id: tasks[0].id,
            owner_attestation_id: owned ? await authorizeOwner(tx, hooks.principal, request) : null,
          };
          await assertOwnerBinding(tx, hooks.principal, binding);
          const result = await reserveWithin(tx, binding);
          if (hooks.beforeResult) await hooks.beforeResult(tx);
          if (failBeforeCommit) throw new Error("FIXTURE_CAPTURE_BEFORE_COMMIT");
          return { ...result, binding };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
      }

      const captureLead = await lead();
      const capturePayment = await payment(captureLead);
      const request = captureRequest(capturePayment);
      const captureBefore = await financialSnapshot(capturePayment);
      await assert.rejects(captureAndReserve(first, request, {}, true), /FIXTURE_CAPTURE_BEFORE_COMMIT/);
      assert.equal((await second.$queryRaw`
        SELECT operation_id FROM fixture_receipt_reservations WHERE operation_id = ${request.operation_id}
      `).length, 0);
      const captures = await Promise.all([
        captureAndReserve(first, request), captureAndReserve(second, request),
      ]);
      assert.deepEqual(captures.map(result => result.replay).sort(), [false, true]);
      assert.deepEqual(captures[0].binding, captures[1].binding);
      await assert.rejects(captureAndReserve(second, { ...request, actor_id: "other-fixture-actor" }),
        /FIXTURE_OWNER_ACCESS_DENIED/);
      await assert.rejects(captureAndReserve(second, captureRequest(capturePayment)),
        /FIXTURE_EVIDENCE_VERSION_CONFLICT/);
      const captured = captures[0].binding;
      assert.equal((await finalize(second, captured)).replay, false);
      assert.deepEqual(await financialSnapshot(capturePayment), captureBefore);
      await verifyCommission(captureLead, 0);

      const competingCaptureLead = await lead();
      const competingCapturePayment = await payment(competingCaptureLead);
      const competingRequests = [captureRequest(competingCapturePayment), captureRequest(competingCapturePayment)];
      const competingCaptures = await Promise.allSettled([
        captureAndReserve(first, competingRequests[0]),
        captureAndReserve(second, competingRequests[1]),
      ]);
      const captureWinner = competingCaptures.findIndex(result => result.status === "fulfilled");
      assert.notEqual(captureWinner, -1);
      assert.equal(competingCaptures[captureWinner].value.replay, false);
      const captureLoser = competingCaptures[1 - captureWinner];
      assert.equal(captureLoser.status, "rejected");
      assert.equal(captureLoser.reason.message, "FIXTURE_EVIDENCE_VERSION_CONFLICT");
      const [uniqueCapture] = await second.$queryRaw`
        SELECT * FROM fixture_receipt_reservations
        WHERE evidence_id = ${competingCapturePayment.evidence.id}
          AND evidence_version = ${competingCapturePayment.evidence.submittedAt}
      `;
      checkReservation(uniqueCapture, competingCaptures[captureWinner].value.binding);
      assert.equal(uniqueCapture.committed_at, null);
      await verifyCommission(competingCaptureLead, 0);

      // No reservation may be created from inconsistent current records.
      for (const mismatch of ["intent", "version", "task", "terms", "status"]) {
        const captureLead = await lead();
        const capturePayment = await payment(captureLead);
        const request = captureRequest(capturePayment);
        let error;
        if (mismatch === "intent") {
          request.intent_id = randomUUID();
          error = /FIXTURE_CAPTURE_EVIDENCE_CHANGED/;
        } else if (mismatch === "version") {
          request.evidence_version = new Date(request.evidence_version.getTime() - 1);
          error = /FIXTURE_CAPTURE_EVIDENCE_CHANGED/;
        } else if (mismatch === "task") {
          await second.humanReviewTask.deleteMany({ where: { entityId: request.evidence_id } });
          error = /FIXTURE_CAPTURE_TASK_CHANGED/;
        } else if (mismatch === "terms") {
          await second.paymentIntent.update({ where: { id: request.intent_id }, data: { amount: 1001 } });
          error = /FIXTURE_CAPTURE_SNAPSHOT_CHANGED/;
        } else {
          await second.paymentIntent.update({ where: { id: request.intent_id }, data: { status: "CANCELLED" } });
          error = /FIXTURE_CAPTURE_INTENT_CHANGED/;
        }
        const before = await financialSnapshot(capturePayment);
        await assert.rejects(captureAndReserve(first, request), error);
        assert.equal((await second.$queryRaw`
          SELECT operation_id FROM fixture_receipt_reservations WHERE operation_id = ${request.operation_id}
        `).length, 0);
        assert.deepEqual(await financialSnapshot(capturePayment), before);
        await verifyCommission(captureLead, 0);
      }

      // Capture vs the actual service writers: require a real wait-for edge.
      for (const kind of ["submit", "review"]) {
        for (const writerFirst of [true, false]) {
          const captureLead = await lead();
          const capturePayment = await payment(captureLead);
          const request = captureRequest(capturePayment);
          const runWriter = hooks => {
            const writer = writerWithHooks(first, hooks);
            return kind === "submit"
              ? writer.submitEvidence(resubmit(capturePayment))
              : writer.reviewEvidence(decision(capturePayment, "PAYMENT_CONFIRMED", "fixture-capture-reviewer"));
          };
          const runCapture = hooks => captureAndReserve(second, request, hooks);
          const [holder, waiter] = await (writerFirst
            ? raceOnRow(runWriter, runCapture)
            : raceOnRow(runCapture, runWriter));
          const [writerResult, result] = writerFirst ? [holder, waiter] : [waiter, holder];
          assert.equal(writerResult.status, "fulfilled");
          const rows = await first.$queryRaw`
            SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${request.operation_id}
          `;
          if (writerFirst) {
            assert.equal(result.status, "rejected");
            assert.equal(result.reason.message, "FIXTURE_CAPTURE_EVIDENCE_CHANGED");
            assert.equal(rows.length, 0);
          } else {
            assert.equal(result.status, "fulfilled");
            assert.equal(result.value.replay, false);
            const binding = result.value.binding;
            assert.equal(rows.length, 1);
            checkReservation(rows[0], binding);
            assert.equal(rows[0].committed_at, null);
            assert.deepEqual(await captureAndReserve(second, request), { replay: true, binding });
            await assert.rejects(finalize(second, binding), /FIXTURE_EVIDENCE_CHANGED/);
          }
          if (kind === "review") {
            await verifyPayment(capturePayment, "PAYMENT_CONFIRMED");
            await verifyCommission(captureLead, 1);
          } else {
            const current = await financialSnapshot(capturePayment);
            assert.equal(current.intent.status, "UNDER_REVIEW");
            assert.equal(current.intent.paymentVerification, null);
            assert.ok(current.intent.paymentEvidence.submittedAt > request.evidence_version);
            assert.equal(current.tasks.length, 1);
            assert.equal(current.tasks[0].payload.submittedAt,
              current.intent.paymentEvidence.submittedAt.toISOString());
            await verifyCommission(captureLead, 0);
          }
        }
      }
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "53");
      assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "11");
      console.log("PASS fixture receipt atomic capture: rollback, exact replay, inconsistent snapshot denial and real writer races");

      // Combine real local create-only bytes with durable PostgreSQL state.
      // No storage provider, ambient database, or runtime endpoint is used.
      const { assertReceiptBytesMatch } = require("../src/modules/payments/services/receipt-byte-integrity.ts");
      const { assertReceiptEvidenceBindingMatches } = require("../src/modules/payments/services/receipt-evidence-binding.ts");
      const recoveryRoot = await fs.promises.mkdtemp(path.join(directory, "receipt-recovery-"));
      try {
        await fs.promises.mkdir(path.join(recoveryRoot, "receipts"));
        const bytes = Buffer.from("synthetic receipt");
        let reads = 0;
        let writes = 0;

        function localObject(binding) {
          const evidenceBinding = {
            paymentIntentId: binding.intent_id, evidenceId: binding.evidence_id,
            submittedAt: binding.evidence_version.toISOString(),
            object: { bucket: "payment-receipts", key: binding.object_key },
            digest: { size: binding.size_bytes, sha256: binding.digest },
          };
          assertReceiptEvidenceBindingMatches(evidenceBinding, evidenceBinding);
          return path.join(recoveryRoot, binding.object_key);
        }

        async function loadRecoveryBinding(client, actor, request, principal) {
          // Separate verified fixture principal from request fields.
          if (actor !== request.actor_id || (principal ? principalActor(principal) !== actor : actor !== "fixture-operator")) {
            throw new Error("FIXTURE_RECOVERY_ACCESS_DENIED");
          }
          if (principal) await authorizeOwner(client, principal, request);
          const prior = await capturedReplay(client, request);
          if (!prior) throw new Error("FIXTURE_RECOVERY_RESERVATION_MISSING");
          await assertOwnerBinding(client, principal, prior.binding);
          return prior.binding;
        }

        // Short authorization transaction only. No object I/O while holding
        // identity, account or financial locks. Session hooks are mandatory
        // for the new session-gated path; historical fixture calls stay separate.
        async function checkLocalAccess(client, actor, request, principal, hooks) {
          if (!hooks) return loadRecoveryBinding(client, actor, request, principal);
          if (!principal || hooks.principal !== principal || !hooks.beforeAccess || !hooks.beforeResult)
            throw new Error("FIXTURE_RECOVERY_ACCESS_DENIED");
          return client.$transaction(async tx => {
            await lockPrincipalAccess(tx, hooks);
            const binding = await loadRecoveryBinding(tx, actor, request, principal);
            await hooks.beforeResult(tx);
            return binding;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }

        async function createLocal(client, actor, request, content, principal, options = {}) {
          const binding = await checkLocalAccess(client, actor, request, principal, options.hooks);
          const measured = await measureReceiptBytes((async function* () { yield content; })(), 1024);
          assertReceiptBytesMatch(measured, { size: binding.size_bytes, sha256: binding.digest });
          const filename = localObject(binding);
          if (options.hooks) await checkLocalAccess(client, actor, request, principal, options.hooks);
          else await assertOwnerBinding(client, principal, binding);
          writes += 1;
          await fs.promises.writeFile(filename, content, { flag: "wx" });
          // Test-only barrier after the actual create-only write. Revocation
          // cannot recall persisted bytes; deny the result and leave the
          // immutable object for an independently authorized recovery.
          if (options.afterWrite) await options.afterWrite();
          if (options.hooks) await checkLocalAccess(client, actor, request, principal, options.hooks);
          else await assertOwnerBinding(client, principal, binding);
        }

        async function observeRecovery(client, actor, request, open = fs.createReadStream, principal, hooks) {
          const binding = await checkLocalAccess(client, actor, request, principal, hooks);
          const filename = localObject(binding);
          reads += 1;
          let missing = false;
          try {
            const actual = await measureReceiptBytes(open(filename), 1024);
            assertReceiptBytesMatch(actual, { size: binding.size_bytes, sha256: binding.digest });
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
            missing = true;
          }
          // Read durable commitment after byte observation. This is an
          // observation, not permission to upload or approve a payment.
          const [stored] = await client.$queryRaw`
            SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${binding.operation_id}
          `;
          checkReservation(stored, binding);
          if (hooks) await checkLocalAccess(client, actor, request, principal, hooks);
          else await assertOwnerBinding(client, principal, stored);
          if (missing) {
            if (stored.committed_at) throw new Error("FIXTURE_COMMITTED_BYTES_MISSING");
            return { state: "MISSING_OBSERVATION" };
          }
          return stored.committed_at
            ? { state: "COMMITTED", binding, committedAt: stored.committed_at }
            : { state: "VERIFIED_UNBOUND", binding };
        }

        async function recoverVerified(client, actor, request, failBeforeCommit = false, principal, options = {}) {
          const observation = await observeRecovery(client, actor, request, options.open || fs.createReadStream, principal, options.hooks);
          if (observation.state === "MISSING_OBSERVATION") return observation;
          // The local fixture assumes create-only immutable bytes. The
          // finalizer revalidates the financial snapshot under its own locks.
          return finalize(client, observation.binding, failBeforeCommit, options.hooks || { principal });
        }

        // Lose the successful capture response; a fresh database client must
        // recover the same immutable operation rather than allocate another.
        const recoveryLead = await lead();
        const recoveryPayment = await payment(recoveryLead);
        const recoveryRequest = captureRequest(recoveryPayment);
        const beforeRecovery = await financialSnapshot(recoveryPayment);
        await assert.rejects((async () => {
          await captureAndReserve(first, recoveryRequest);
          throw new Error("FIXTURE_LOST_CAPTURE_RESPONSE");
        })(), /FIXTURE_LOST_CAPTURE_RESPONSE/);
        const recoveredClient = new PrismaClient({ datasources: { db: { url: url.href } } });
        clients.push(recoveredClient);
        await recoveredClient.$connect();
        const recoveredIdentity = await recoveredClient.$queryRawUnsafe(
          "SELECT current_database() AS db, inet_server_addr() IS NULL AS socket");
        assert.deepEqual(recoveredIdentity, [{ db, socket: true }]);
        const replayCapture = await captureAndReserve(recoveredClient, recoveryRequest);
        assert.equal(replayCapture.replay, true);
        const recoveredBinding = replayCapture.binding;
        assert.deepEqual(await observeRecovery(recoveredClient, "fixture-operator", recoveryRequest),
          { state: "MISSING_OBSERVATION" });
        const readsBeforeDenial = reads;
        await assert.rejects(observeRecovery(recoveredClient, "other-actor", recoveryRequest),
          /FIXTURE_RECOVERY_ACCESS_DENIED/);
        await assert.rejects(observeRecovery(recoveredClient, "fixture-operator", {
          ...recoveryRequest, object_key: createReceiptObjectIdentity().key,
        }), /FIXTURE_RESERVATION_CONFLICT/);
        await assert.rejects(observeRecovery(recoveredClient, "fixture-operator", {
          ...recoveryRequest, operation_id: randomUUID(),
        }), /FIXTURE_RECOVERY_RESERVATION_MISSING/);
        assert.equal(reads, readsBeforeDenial);
        assert.equal(writes, 0);

        // Upload completed but its response was lost. Never issue a second
        // write during reconciliation, even when persistence first rolls back.
        await assert.rejects((async () => {
          await createLocal(first, "fixture-operator", recoveryRequest, bytes);
          throw new Error("FIXTURE_LOST_UPLOAD_RESPONSE");
        })(), /FIXTURE_LOST_UPLOAD_RESPONSE/);
        assert.equal((await observeRecovery(recoveredClient, "fixture-operator", recoveryRequest)).state,
          "VERIFIED_UNBOUND");
        await assert.rejects(recoverVerified(first, "fixture-operator", recoveryRequest, true),
          /FIXTURE_BEFORE_COMMIT/);
        assert.equal((await observeRecovery(recoveredClient, "fixture-operator", recoveryRequest)).state,
          "VERIFIED_UNBOUND");
        await assert.rejects((async () => {
          await recoverVerified(first, "fixture-operator", recoveryRequest);
          throw new Error("FIXTURE_LOST_FINALIZE_RESPONSE");
        })(), /FIXTURE_LOST_FINALIZE_RESPONSE/);
        const observedCommit = await observeRecovery(recoveredClient, "fixture-operator", recoveryRequest);
        assert.equal(observedCommit.state, "COMMITTED");
        assert.deepEqual(await recoverVerified(recoveredClient, "fixture-operator", recoveryRequest),
          { replay: true, committedAt: observedCommit.committedAt });
        assert.equal(writes, 1);
        assert.deepEqual(await fs.promises.readFile(localObject(recoveredBinding)), bytes);
        assert.deepEqual(await financialSnapshot(recoveryPayment), beforeRecovery);
        await verifyCommission(recoveryLead, 0);

        // Missing committed bytes are an incident, never a fresh write.
        await fs.promises.unlink(localObject(recoveredBinding));
        await assert.rejects(recoverVerified(second, "fixture-operator", recoveryRequest),
          /FIXTURE_COMMITTED_BYTES_MISSING/);
        assert.equal(writes, 1);
        const [retained] = await second.$queryRaw`
          SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${recoveryRequest.operation_id}
        `;
        assert.equal(retained.committed_at.getTime(), observedCommit.committedAt.getTime());

        // Two recovery workers independently verify the same complete bytes.
        // Both reach the durable finalizer; exactly one commits.
        const concurrentLead = await lead();
        const concurrentPayment = await payment(concurrentLead);
        const concurrentRequest = captureRequest(concurrentPayment);
        await captureAndReserve(first, concurrentRequest);
        await createLocal(first, "fixture-operator", concurrentRequest, bytes);
        const outcomes = await Promise.all([
          recoverVerified(first, "fixture-operator", concurrentRequest),
          recoverVerified(recoveredClient, "fixture-operator", concurrentRequest),
        ]);
        assert.deepEqual(outcomes.map(result => result.replay).sort(), [false, true]);
        assert.equal(outcomes[0].committedAt.getTime(), outcomes[1].committedAt.getTime());
        assert.equal(writes, 2);
        await verifyCommission(concurrentLead, 0);

        // Partial data or a transient read failure is not authoritative absence.
        const partialLead = await lead();
        const partialPayment = await payment(partialLead);
        const partialRequest = captureRequest(partialPayment);
        const partialBinding = (await captureAndReserve(first, partialRequest)).binding;
        const partial = bytes.subarray(0, 4);
        await fs.promises.writeFile(localObject(partialBinding), partial, { flag: "wx" });
        await assert.rejects(recoverVerified(second, "fixture-operator", partialRequest),
          /RECEIPT_BYTE_MISMATCH/);
        await assert.rejects(observeRecovery(second, "fixture-operator", partialRequest,
          async function* () { throw Object.assign(new Error("fixture transient read"), { code: "EIO" }); }),
          error => error.code === "EIO");
        assert.deepEqual(await fs.promises.readFile(localObject(partialBinding)), partial);
        const [partialRow] = await second.$queryRaw`
          SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${partialRequest.operation_id}
        `;
        assert.equal(partialRow.committed_at, null);
        assert.equal(writes, 2);
        await verifyCommission(partialLead, 0);

        // Verified orphan bytes do not authorize finalizing a stale version.
        const staleLead = await lead();
        const stalePayment = await payment(staleLead);
        const staleRequest = captureRequest(stalePayment);
        const staleBinding = (await captureAndReserve(first, staleRequest)).binding;
        await createLocal(first, "fixture-operator", staleRequest, bytes);
        await service.submitEvidence(resubmit(stalePayment));
        assert.equal((await observeRecovery(second, "fixture-operator", staleRequest)).state,
          "VERIFIED_UNBOUND");
        await assert.rejects(recoverVerified(second, "fixture-operator", staleRequest),
          /FIXTURE_EVIDENCE_CHANGED/);
        assert.deepEqual(await fs.promises.readFile(localObject(staleBinding)), bytes);
        const [staleRow] = await second.$queryRaw`
          SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${staleRequest.operation_id}
        `;
        assert.equal(staleRow.committed_at, null);
        assert.equal(writes, 3);
        await verifyCommission(staleLead, 0);
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "57");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "13");
        console.log("PASS fixture receipt durable recovery: lost responses, fresh client, verified bytes, concurrent replay and containment");

        // This writer receives a synthetic trusted attestation, not a payer
        // assertion from an HTTP request. Assignment and audit commit together.
        async function assignAttestedOwner(client, payment, principal, attestation, fail = false) {
          principalActor(principal);
          assert.equal(attestation.source, "fixture-reviewed-payer-record");
          assert.ok(attestation.version && attestation.operator);
          return client.$transaction(async tx => {
            const [intent] = await tx.$queryRaw`
              SELECT type FROM payment_intents WHERE id = ${payment.intent.id} FOR UPDATE
            `;
            if (!intent || intent.type !== (principal.role === "DRIVER" ? "DRIVER_SUBSCRIPTION" : "ADVERTISER_CAMPAIGN")) {
              throw new Error("FIXTURE_OWNER_TYPE_MISMATCH");
            }
            const [existing] = await tx.$queryRaw`
              SELECT id, owner_role, owner_id, source_ref, source_version, verified_by
              FROM fixture_owner_attestations WHERE payment_intent_id = ${payment.intent.id}
            `;
            if (existing) {
              if (existing.owner_role !== principal.role || existing.owner_id !== principal.id ||
                  existing.source_ref !== attestation.source || existing.source_version !== attestation.version ||
                  existing.verified_by !== attestation.operator) throw new Error("FIXTURE_OWNER_ATTESTATION_CONFLICT");
              await authorizeOwner(tx, principal, { intent_id: payment.intent.id, actor_id: principalActor(principal) });
              return { id: existing.id, replay: true };
            }
            await tx.$executeRaw`
              INSERT INTO payment_intent_owners (payment_intent_id, driver_id, advertiser_id, assigned_by)
              VALUES (${payment.intent.id}, ${principal.role === "DRIVER" ? principal.id : null},
                ${principal.role === "ADVERTISER" ? principal.id : null}::uuid, ${attestation.operator})
            `;
            const id = randomUUID();
            await tx.$executeRaw`
              INSERT INTO fixture_owner_attestations
                (id, payment_intent_id, owner_role, owner_id, source_ref, source_version, verified_by)
              VALUES (${id}, ${payment.intent.id}, ${principal.role}, ${principal.id},
                ${attestation.source}, ${attestation.version}, ${attestation.operator})
            `;
            if (fail) throw new Error("FIXTURE_OWNER_ASSIGNMENT_ROLLBACK");
            return { id, replay: false };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }

        const ownerDriverB = await first.driver.create({ data: {
          fullName: "Fixture receipt owner B", phone: "8095550188",
        } });
        const ownerAdvertiserB = await first.advertiser.create({ data: {
          companyName: "Fixture receipt owner B", contactName: "Fixture", email: "owner-c@example.invalid",
        } });
        async function enrollFixtureAccess(client, principal) {
          principalActor(principal);
          await client.$executeRaw`
            INSERT INTO fixture_owner_access (owner_role, owner_id)
            VALUES (${principal.role}, ${principal.id})
          `;
        }

        async function revokeFixtureAccess(client, principal, actor, reason, hooks = {}) {
          principalActor(principal);
          assert.ok(typeof actor === "string" && actor.trim() && typeof reason === "string" && reason.trim());
          return client.$transaction(async tx => {
            if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
            const [existing] = await tx.$queryRaw`
              SELECT revoked_at, revoked_by, reason FROM fixture_owner_access
              WHERE owner_role = ${principal.role} AND owner_id = ${principal.id} FOR UPDATE
            `;
            if (!existing) throw new Error("FIXTURE_ACCESS_GATE_MISSING");
            if (existing.revoked_at) {
              if (existing.revoked_by !== actor || existing.reason !== reason) {
                throw new Error("FIXTURE_REVOCATION_CONFLICT");
              }
              return { replay: true, ...existing };
            }
            const [changed] = await tx.$queryRaw`
              UPDATE fixture_owner_access SET revoked_at = CURRENT_TIMESTAMP, revoked_by = ${actor}, reason = ${reason}
              WHERE owner_role = ${principal.role} AND owner_id = ${principal.id}
              RETURNING revoked_at, revoked_by, reason
            `;
            if (hooks.afterEvidence) await hooks.afterEvidence(tx);
            return { replay: false, ...changed };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }

        const attestation = { source: "fixture-reviewed-payer-record", version: randomUUID(), operator: "fixture-verified-operator" };
        for (const [role, owner, other, type] of [
          ["DRIVER", driver.id, ownerDriverB.id, "DRIVER_SUBSCRIPTION"],
          ["ADVERTISER", advertiser.id, ownerAdvertiserB.id, "ADVERTISER_CAMPAIGN"],
        ]) {
          const principal = { role, id: owner };
          const outsider = { role, id: other };
          await enrollFixtureAccess(first, principal);
          await enrollFixtureAccess(first, outsider);
          const payerLead = await lead(role);
          const payerPayment = await payment(payerLead, type);
          const ownedRequest = { ...captureRequest(payerPayment), actor_id: principalActor(principal) };
          await assert.rejects(captureAndReserve(first, ownedRequest, { principal }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await first.paymentIntent.update({ where: { id: payerPayment.intent.id },
            data: { metadata: { ownerId: owner, ownerRole: role, verified: true } } });
          await assert.rejects(captureAndReserve(first, ownedRequest, { principal }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(assignAttestedOwner(first, payerPayment, principal, attestation, true),
            /FIXTURE_OWNER_ASSIGNMENT_ROLLBACK/);
          assert.equal((await second.$queryRaw`
            SELECT payment_intent_id FROM payment_intent_owners WHERE payment_intent_id = ${payerPayment.intent.id}
          `).length, 0);
          const assigned = await Promise.all([
            assignAttestedOwner(first, payerPayment, principal, attestation),
            assignAttestedOwner(second, payerPayment, principal, attestation),
          ]);
          assert.deepEqual(assigned.map(x => x.replay).sort(), [false, true]);
          assert.equal(assigned[0].id, assigned[1].id);
          await assert.rejects(assignAttestedOwner(second, payerPayment, outsider, attestation),
            /FIXTURE_OWNER_ATTESTATION_CONFLICT/);
          const wrongRole = { role: role === "DRIVER" ? "ADVERTISER" : "DRIVER", id: role === "DRIVER" ? advertiser.id : driver.id };
          await assert.rejects(assignAttestedOwner(second, payerPayment, wrongRole, attestation),
            /FIXTURE_OWNER_TYPE_MISMATCH/);
          await assert.rejects(captureAndReserve(second, { ...ownedRequest, actor_id: principalActor(wrongRole) },
            { principal: wrongRole }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(assignAttestedOwner(second, payerPayment, principal, { ...attestation, version: randomUUID() }),
            /FIXTURE_OWNER_ATTESTATION_CONFLICT/);
          await assert.rejects(captureAndReserve(second, ownedRequest, { principal: outsider }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(captureAndReserve(second, { ...ownedRequest, actor_id: principalActor(outsider) },
            { principal: outsider }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(captureAndReserve(first, captureRequest(payerPayment)), /FIXTURE_OWNER_ACCESS_DENIED/);
          const before = await financialSnapshot(payerPayment);
          const captured = await captureAndReserve(first, ownedRequest, { principal });
          assert.equal(captured.binding.owner_attestation_id, assigned[0].id);
          assert.deepEqual(await captureAndReserve(second, ownedRequest, { principal }), { replay: true, binding: captured.binding });
          await assert.rejects(finalize(second, captured.binding), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(finalize(second, captured.binding, false, { principal: outsider }), /FIXTURE_OWNER_ACCESS_DENIED/);
          const accessBefore = { reads, writes };
          await assert.rejects(observeRecovery(second, ownedRequest.actor_id, ownedRequest, fs.createReadStream, outsider),
            /FIXTURE_RECOVERY_ACCESS_DENIED/);
          await assert.rejects(createLocal(second, ownedRequest.actor_id, ownedRequest, bytes, outsider),
            /FIXTURE_RECOVERY_ACCESS_DENIED/);
          const spoofed = { ...ownedRequest, actor_id: principalActor(outsider) };
          await assert.rejects(observeRecovery(second, spoofed.actor_id, spoofed, fs.createReadStream, outsider),
            /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(createLocal(second, spoofed.actor_id, spoofed, bytes, outsider),
            /FIXTURE_OWNER_ACCESS_DENIED/);
          assert.deepEqual({ reads, writes }, accessBefore);
          await createLocal(first, ownedRequest.actor_id, ownedRequest, bytes, principal);
          const recovered = await recoverVerified(second, ownedRequest.actor_id, ownedRequest, false, principal);
          assert.equal(recovered.replay, false);
          await assert.rejects(finalize(second, captured.binding, false, { principal: outsider }), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(captureAndReserve(second, ownedRequest, { principal: outsider }), /FIXTURE_OWNER_ACCESS_DENIED/);
          assert.deepEqual(await recoverVerified(recoveredClient, ownedRequest.actor_id, ownedRequest, false, principal),
            { replay: true, committedAt: recovered.committedAt });
          await assert.rejects(second.$executeRaw`
            UPDATE fixture_owner_attestations SET owner_id = ${other} WHERE id = ${assigned[0].id}
          `, /FIXTURE_OWNER_ASSIGNMENT_IMMUTABLE/);
          await assert.rejects(second.$executeRaw`
            DELETE FROM payment_intent_owners WHERE payment_intent_id = ${payerPayment.intent.id}
          `, /FIXTURE_OWNER_ASSIGNMENT_IMMUTABLE/);
          assert.deepEqual(await financialSnapshot(payerPayment), before);
          await verifyCommission(payerLead, 0);
        }

        // Existing registry rows alone are not sufficient provenance.
        const unattested = { ...captureRequest(advertiserPayment), actor_id: principalActor({ role: "ADVERTISER", id: advertiser.id }) };
        await assert.rejects(captureAndReserve(first, unattested, { principal: { role: "ADVERTISER", id: advertiser.id } }),
          /FIXTURE_OWNER_ACCESS_DENIED/);
        assert.equal(await sql("SELECT count(*) FROM fixture_owner_attestations"), "2");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "59");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "15");
        console.log("PASS fixture receipt attested ownership: atomic assignment, same-role denial, provenance and protected recovery");

        // Exercise account-wide revocation for capture and finalization in
        // both lock orders, for both payer roles across the four schedules.
        let schedule = 0;
        for (const kind of ["capture", "finalize"]) {
          for (const revokeFirst of [true, false]) {
            schedule += 1;
            const role = revokeFirst ? "DRIVER" : "ADVERTISER";
            const entity = role === "DRIVER"
              ? await first.driver.create({ data: {
                fullName: "Fixture revocation driver " + schedule, phone: "809555017" + schedule,
              } })
              : await first.advertiser.create({ data: {
                companyName: "Fixture revocation advertiser " + schedule,
                contactName: "Fixture", email: "revocation-" + schedule + "@example.invalid",
              } });
            const principal = { role, id: entity.id };
            const type = role === "DRIVER" ? "DRIVER_SUBSCRIPTION" : "ADVERTISER_CAMPAIGN";
            const historicLead = await lead(role);
            const historic = await payment(historicLead, type);
            const historyRequest = { ...captureRequest(historic), actor_id: principalActor(principal) };
            await assignAttestedOwner(first, historic, principal, attestation);
            await assert.rejects(captureAndReserve(first, historyRequest, { principal }),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await enrollFixtureAccess(first, principal);
            const historyBinding = (await captureAndReserve(first, historyRequest, { principal })).binding;
            await createLocal(first, historyRequest.actor_id, historyRequest, bytes, principal);
            const historicCommit = await recoverVerified(first, historyRequest.actor_id, historyRequest, false, principal);
            await service.reviewEvidence(decision(historic, "PAYMENT_CONFIRMED", "fixture-revocation-reviewer"));
            await verifyPayment(historic, "PAYMENT_CONFIRMED");
            await verifyCommission(historicLead, 1, role === "DRIVER" ? "DRIVER_REFERRAL" : "ADVERTISER_SALE");
            const historyBefore = await financialSnapshot(historic);

            const targetLead = await lead(role);
            const target = await payment(targetLead, type);
            await assignAttestedOwner(first, target, principal, attestation);
            const targetRequest = { ...captureRequest(target), actor_id: principalActor(principal) };
            const targetBefore = await financialSnapshot(target);
            let targetBinding;
            if (kind === "finalize") {
              targetBinding = (await captureAndReserve(first, targetRequest, { principal })).binding;
              await createLocal(first, targetRequest.actor_id, targetRequest, bytes, principal);
            }

            const runRevoke = hooks => revokeFixtureAccess(first, principal,
              "fixture-security-operator", "fixture-account-revoked", hooks);
            const runOperation = hooks => {
              const gateHooks = { principal, beforeAccess: hooks.beforeEvidence, afterAccess: hooks.afterEvidence };
              return kind === "capture"
                ? captureAndReserve(second, targetRequest, gateHooks)
                : finalize(second, targetBinding, false, gateHooks);
            };
            const [holder, waiter] = await (revokeFirst
              ? raceOnRow(runRevoke, runOperation)
              : raceOnRow(runOperation, runRevoke));
            const [revocation, operation] = revokeFirst ? [holder, waiter] : [waiter, holder];
            assert.equal(revocation.status, "fulfilled");
            assert.equal(revocation.value.replay, false);
            const persisted = await recoveredClient.$queryRaw`
              SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${targetRequest.operation_id}
            `;
            if (revokeFirst) {
              assert.equal(operation.status, "rejected");
              assert.equal(operation.reason.message, "FIXTURE_OWNER_ACCESS_DENIED");
              assert.equal(persisted.length, kind === "capture" ? 0 : 1);
              if (kind === "finalize") assert.equal(persisted[0].committed_at, null);
            } else {
              assert.equal(operation.status, "fulfilled");
              assert.equal(operation.value.replay, false);
              assert.equal(persisted.length, 1);
              if (kind === "capture") checkReservation(persisted[0], operation.value.binding);
              else assert.equal(persisted[0].committed_at.getTime(), operation.value.committedAt.getTime());
            }

            const accessBefore = { reads, writes };
            await assert.rejects(captureAndReserve(recoveredClient, targetRequest, { principal }),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await assert.rejects(captureAndReserve(recoveredClient, historyRequest, { principal }),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await assert.rejects(observeRecovery(recoveredClient, historyRequest.actor_id, historyRequest, fs.createReadStream, principal),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await assert.rejects(createLocal(recoveredClient, targetRequest.actor_id, targetRequest, bytes, principal),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await assert.rejects(recoverVerified(recoveredClient, historyRequest.actor_id, historyRequest, false, principal),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            await assert.rejects(finalize(recoveredClient, historyBinding, false, { principal }),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            if (targetBinding) await assert.rejects(finalize(recoveredClient, targetBinding, false, { principal }),
              /FIXTURE_OWNER_ACCESS_DENIED/);
            assert.deepEqual({ reads, writes }, accessBefore);
            assert.deepEqual(await revokeFixtureAccess(second, principal, "fixture-security-operator", "fixture-account-revoked"),
              { ...revocation.value, replay: true });
            await assert.rejects(revokeFixtureAccess(second, principal, "fixture-other-operator", "fixture-account-revoked"),
              /FIXTURE_REVOCATION_CONFLICT/);
            await assert.rejects(second.$executeRaw`
              UPDATE fixture_owner_access SET revoked_at = NULL, revoked_by = NULL, reason = NULL
              WHERE owner_role = ${role} AND owner_id = ${principal.id}
            `, /FIXTURE_ACCESS_HISTORY_IMMUTABLE/);
            await assert.rejects(second.$executeRaw`
              DELETE FROM fixture_owner_access WHERE owner_role = ${role} AND owner_id = ${principal.id}
            `, /FIXTURE_ACCESS_HISTORY_IMMUTABLE/);
            const [historyRow] = await second.$queryRaw`
              SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${historyRequest.operation_id}
            `;
            checkReservation(historyRow, historyBinding);
            assert.equal(historyRow.committed_at.getTime(), historicCommit.committedAt.getTime());
            assert.deepEqual(await fs.promises.readFile(localObject(historyBinding)), bytes);
            assert.deepEqual(await financialSnapshot(historic), historyBefore);
            assert.deepEqual(await financialSnapshot(target), targetBefore);
            await verifyCommission(historicLead, 1, role === "DRIVER" ? "DRIVER_REFERRAL" : "ADVERTISER_SALE");
            await verifyCommission(targetLead, 0);
          }
        }

        // A revocation while bytes are being read cannot retract those bytes
        // internally, but must suppress the successful observation and commit.
        const readPrincipal = { role: "ADVERTISER", id: ownerAdvertiserB.id };
        const readLead = await lead();
        const readPayment = await payment(readLead);
        await assignAttestedOwner(first, readPayment, readPrincipal, attestation);
        const readRequest = { ...captureRequest(readPayment), actor_id: principalActor(readPrincipal) };
        const readBinding = (await captureAndReserve(first, readRequest, { principal: readPrincipal })).binding;
        await createLocal(first, readRequest.actor_id, readRequest, bytes, readPrincipal);
        await assert.rejects(observeRecovery(first, readRequest.actor_id, readRequest,
          async function* (filename) {
            const content = await fs.promises.readFile(filename);
            await revokeFixtureAccess(second, readPrincipal, "fixture-security-operator", "fixture-mid-read-revoke");
            yield content;
          }, readPrincipal), /FIXTURE_OWNER_ACCESS_DENIED/);
        const [readRow] = await second.$queryRaw`
          SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${readBinding.operation_id}
        `;
        assert.equal(readRow.committed_at, null);
        await verifyCommission(readLead, 0);
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "67");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "20");
        console.log("PASS fixture receipt access revocation: account-wide denial, immutable audit, lock races and mid-read containment");

        // Real Prisma unique lookup, using separate disposable account rows.
        const { resolveFinancialDriverLink } = require("../src/modules/auth/financial-driver-link.ts");
        const { FinancialOwnerIdentityAdapter } = require("../src/modules/auth/financial-owner-identity.adapter.ts");
        const authA = randomUUID(), authB = randomUUID(), sessionId = randomUUID();
        const linkedA = await first.driver.create({ data: {
          fullName: "Fixture financial link A", phone: "8095550161", authUserId: authA,
        } });
        const linkedB = await first.driver.create({ data: {
          fullName: "Fixture financial link B", phone: "8095550162", authUserId: authB,
        } });
        const unlinked = await first.driver.create({ data: {
          fullName: "Fixture financial link missing", phone: "8095550163",
        } });
        const expectedA = { kind: "driver-auth-link", authUserId: authA, entityId: linkedA.id };
        const denied = { kind: "denied" };
        assert.equal(linkedA.status, "PENDIENTE_PAGO");
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedA.id), expectedA);
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedB.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, authB, linkedA.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, randomUUID(), unlinked.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, unlinked.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, linkedA.id, linkedA.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, "", linkedA.id), denied);
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedA.phone), denied);
        assert.deepEqual(await resolveFinancialDriverLink({
          driver: { findUnique: async () => { throw new Error("fixture database unavailable"); } },
        }, authA, linkedA.id), { kind: "unavailable" });

        await assert.rejects(second.driver.update({
          where: { id: linkedB.id }, data: { authUserId: authA },
        }), error => error.code === "P2002");
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedA.id), expectedA);

        // Actual adapter with the real link port, but synthetic Auth and
        // session/access ports. A link alone is not a durable permission.
        const request = {
          headers: { authorization: "Bearer fixture.header.signature" },
          rawHeaders: ["Authorization", "Bearer fixture.header.signature"],
          user: { id: authA, role: "DRIVER", entityId: linkedA.id },
          supabaseSessionVerified: true,
        };
        let accessActive = true;
        const identityAdapter = new FinancialOwnerIdentityAdapter({
          decode: () => ({
            sub: authA, session_id: sessionId, role: "authenticated",
            aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600,
          }),
          getFreshUser: async () => ({
            kind: "verified", user: { id: authA, is_anonymous: false,
              app_metadata: { role: "DRIVER", entityId: linkedA.id } },
          }),
          resolveAuthority: async identity => {
            const link = await resolveFinancialDriverLink(second, identity.authUserId, identity.entityId);
            if (link.kind !== "driver-auth-link") return link;
            return { kind: "verified", link, accessActive,
              session: { authUserId: authA, sessionId, active: true } };
          },
        });
        const verified = { kind: "identity-verified", authUserId: authA,
          sessionId, role: "DRIVER", entityId: linkedA.id };
        assert.deepEqual(await identityAdapter.verify(request, false), verified);
        accessActive = false;
        assert.deepEqual(await identityAdapter.verify(request, false), { kind: "denied", status: 403 });
        accessActive = true;

        await assert.rejects(first.$transaction(async tx => {
          await tx.driver.update({ where: { id: linkedA.id }, data: { authUserId: null } });
          assert.deepEqual(await resolveFinancialDriverLink(tx, authA, linkedA.id), denied);
          // Another client must see the committed link until rollback.
          assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedA.id), expectedA);
          throw new Error("FIXTURE_DRIVER_LINK_ROLLBACK");
        }), /FIXTURE_DRIVER_LINK_ROLLBACK/);
        assert.deepEqual(await identityAdapter.verify(request, false), verified);

        await first.$transaction(async tx => {
          await tx.driver.update({ where: { id: linkedA.id }, data: { authUserId: null } });
          await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: authA } });
        });
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, linkedA.id), denied);
        assert.deepEqual(await identityAdapter.verify(request, false), { kind: "denied", status: 403 });
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, unlinked.id),
          { kind: "driver-auth-link", authUserId: authA, entityId: unlinked.id });
        assert.deepEqual(await resolveFinancialDriverLink(second, authB, linkedB.id),
          { kind: "driver-auth-link", authUserId: authB, entityId: linkedB.id });
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "67");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "20");
        console.log("PASS fixture financial driver link: unique subject, rollback, reassignment and stale identity denial");

        // Fixture-only generation on the real Driver row. No runtime schema change.
        await sql(`ALTER TABLE drivers ADD COLUMN fixture_identity_generation
          bigint NOT NULL DEFAULT 0 CHECK (fixture_identity_generation >= 0)`);
        await sql(`CREATE FUNCTION fixture_advance_identity_generation()
          RETURNS trigger LANGUAGE plpgsql AS $fixture_generation$
          BEGIN
            IF TG_OP = 'DELETE' THEN
              RAISE EXCEPTION 'FIXTURE_IDENTITY_HISTORY_IMMUTABLE';
            ELSIF TG_OP = 'INSERT' THEN
              IF NEW.fixture_identity_generation <> 0 THEN
                RAISE EXCEPTION 'FIXTURE_IDENTITY_HISTORY_IMMUTABLE';
              END IF;
              RETURN NEW;
            END IF;
            IF NEW.id IS DISTINCT FROM OLD.id OR
              NEW.fixture_identity_generation IS DISTINCT FROM OLD.fixture_identity_generation THEN
              RAISE EXCEPTION 'FIXTURE_IDENTITY_HISTORY_IMMUTABLE';
            END IF;
            IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
              NEW.fixture_identity_generation := OLD.fixture_identity_generation + 1;
            END IF;
            RETURN NEW;
          END;
          $fixture_generation$`);
        await sql(`CREATE TRIGGER fixture_identity_generation_guard
          BEFORE INSERT OR UPDATE OR DELETE ON drivers FOR EACH ROW
          EXECUTE FUNCTION fixture_advance_identity_generation()`);

        // Synthetic authority only: deliberately not a replica of auth.sessions.
        await sql(`CREATE TABLE fixture_financial_sessions (
          session_id uuid PRIMARY KEY,
          auth_user_id uuid NOT NULL,
          driver_id text NOT NULL REFERENCES drivers(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
          identity_generation bigint NOT NULL CHECK (identity_generation >= 0),
          valid_until timestamptz NOT NULL,
          revoked_at timestamptz,
          revoked_by text,
          CHECK ((revoked_at IS NULL AND revoked_by IS NULL) OR
            (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND length(btrim(revoked_by)) > 0))
        )`);
        await sql(`CREATE FUNCTION fixture_guard_financial_session()
          RETURNS trigger LANGUAGE plpgsql AS $fixture_session$
          BEGIN
            IF TG_OP = 'DELETE' THEN
              RAISE EXCEPTION 'FIXTURE_SESSION_HISTORY_IMMUTABLE';
            END IF;
            IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
              ROW(OLD.session_id, OLD.auth_user_id, OLD.driver_id, OLD.identity_generation, OLD.valid_until)
              IS DISTINCT FROM ROW(NEW.session_id, NEW.auth_user_id, NEW.driver_id, NEW.identity_generation, NEW.valid_until) THEN
              RAISE EXCEPTION 'FIXTURE_SESSION_HISTORY_IMMUTABLE';
            END IF;
            RETURN NEW;
          END;
          $fixture_session$`);
        await sql(`CREATE TRIGGER fixture_financial_session_guard
          BEFORE UPDATE OR DELETE ON fixture_financial_sessions FOR EACH ROW
          EXECUTE FUNCTION fixture_guard_financial_session()`);

        async function enrollSession(client, subject, expiry = new Date(Date.now() + 600000)) {
          // Trusted fixture enrollment only, always a new session ID. Never
          // repair or re-enroll an old bearer using the current generation.
          const id = randomUUID();
          return client.$transaction(async tx => {
            const [driver] = await tx.$queryRaw`
              SELECT id, fixture_identity_generation FROM drivers
              WHERE auth_user_id = ${subject} FOR SHARE
            `;
            if (!driver) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
            await tx.$executeRaw`
              INSERT INTO fixture_financial_sessions
                (session_id, auth_user_id, driver_id, identity_generation, valid_until)
              VALUES (${id}::uuid, ${subject}::uuid, ${driver.id},
                ${driver.fixture_identity_generation}::bigint, ${expiry}::timestamptz)
            `;
            return { authUserId: subject, sessionId: id };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }

        async function readSession(client, identity, lock = false) {
          if (lock) {
            const rows = await client.$queryRaw`
              SELECT session_id FROM fixture_financial_sessions
              WHERE session_id = ${identity.sessionId}::uuid AND auth_user_id = ${identity.authUserId}::uuid
              FOR SHARE
            `;
            if (rows.length !== 1) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
          }
          // Evaluate expiry after any lock wait, using the database clock.
          const [row] = await client.$queryRaw`
            SELECT s.auth_user_id AS "authUserId", s.session_id AS "sessionId", s.driver_id AS "entityId",
              (s.revoked_at IS NULL AND s.valid_until > clock_timestamp()
                AND d.auth_user_id IS NOT DISTINCT FROM s.auth_user_id::text
                AND d.fixture_identity_generation = s.identity_generation) AS active
            FROM fixture_financial_sessions s JOIN drivers d ON d.id = s.driver_id
            WHERE s.session_id = ${identity.sessionId}::uuid AND s.auth_user_id = ${identity.authUserId}::uuid
          `;
          if (!row || row.active !== true) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
          return row;
        }

        async function revokeSession(client, identity, operator, hooks = {}, fail = false) {
          return client.$transaction(async tx => {
            if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
            const [row] = await tx.$queryRaw`
              SELECT revoked_at, revoked_by FROM fixture_financial_sessions
              WHERE session_id = ${identity.sessionId}::uuid AND auth_user_id = ${identity.authUserId}::uuid
              FOR UPDATE
            `;
            if (!row) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
            if (row.revoked_at) {
              if (row.revoked_by !== operator) throw new Error("FIXTURE_SESSION_REVOCATION_CONFLICT");
              return { replay: true, ...row };
            }
            const [changed] = await tx.$queryRaw`
              UPDATE fixture_financial_sessions SET revoked_at = clock_timestamp(), revoked_by = ${operator}
              WHERE session_id = ${identity.sessionId}::uuid
              RETURNING revoked_at, revoked_by
            `;
            if (hooks.afterEvidence) await hooks.afterEvidence(tx);
            if (fail) throw new Error("FIXTURE_SESSION_REVOCATION_ROLLBACK");
            return { replay: false, ...changed };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }

        // New test-only path: require the session lock before the account,
        // reservation, evidence, task and intent locks. Legacy fixture helpers
        // remain separate; this is not a production endpoint.
        const sessionPrincipal = { role: "DRIVER", id: unlinked.id };
        await enrollFixtureAccess(first, sessionPrincipal);
        let otherSession = await enrollSession(first, authA);
        const expiredSession = await enrollSession(first, authA, new Date(Date.now() - 60000));
        const foreignSession = await enrollSession(first, authB);
        await assert.rejects(readSession(second, expiredSession), /FIXTURE_SESSION_ACCESS_DENIED/);
        await assert.rejects(readSession(second, { ...foreignSession, authUserId: authA }), /FIXTURE_SESSION_ACCESS_DENIED/);
        await assert.rejects(readSession(second, { authUserId: authA, sessionId: randomUUID() }), /FIXTURE_SESSION_ACCESS_DENIED/);

        async function verifySessionIdentity(session, client = second) {
          // Same fresh Auth subject and entity; only the durable session varies.
          const adapter = new FinancialOwnerIdentityAdapter({
            decode: () => ({ sub: authA, session_id: session.sessionId,
              role: "authenticated", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 }),
            getFreshUser: async () => ({ kind: "verified", user: {
              id: authA, is_anonymous: false, app_metadata: { role: "DRIVER", entityId: unlinked.id },
            } }),
            resolveAuthority: async identity => {
              const link = await resolveFinancialDriverLink(client, identity.authUserId, identity.entityId);
              if (link.kind !== "driver-auth-link") return link;
              try {
                const current = await readSession(client, identity);
                if (current.entityId !== identity.entityId) return { kind: "denied" };
                await assertActivePrincipal(client, sessionPrincipal);
                return { kind: "verified", link, session: current, accessActive: true };
              } catch (error) {
                if (["FIXTURE_SESSION_ACCESS_DENIED", "FIXTURE_OWNER_ACCESS_DENIED"].includes(error.message)) return { kind: "denied" };
                throw error;
              }
            },
          });
          return adapter.verify({ ...request, user: { id: authA, role: "DRIVER", entityId: unlinked.id } }, false);
        }

        function sessionHooks(identity, hooks = {}) {
          return { principal: sessionPrincipal, async beforeAccess(tx) {
            if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
            const current = await readSession(tx, identity, true);
            if (current.entityId !== sessionPrincipal.id) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
            // FOR SHARE conflicts with a real non-key or key-changing UPDATE.
            // Use the actual Driver row, not a separate synthetic link lock.
            const rows = await tx.$queryRaw`
              SELECT id FROM drivers
              WHERE id = ${sessionPrincipal.id} AND auth_user_id = ${identity.authUserId}
              FOR SHARE
            `;
            if (rows.length !== 1) throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
            // An A->B->A writer may have committed while we waited for Driver.
            await readSession(tx, identity);
            const link = await resolveFinancialDriverLink(tx, identity.authUserId, sessionPrincipal.id);
            if (link.kind !== "driver-auth-link") throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
            if (hooks.afterEvidence) await hooks.afterEvidence(tx);
          }, async beforeResult(tx) {
            // Recheck after any reservation/evidence/task/intent/unique-index
            // wait. A denial here rolls back even an already executed INSERT
            // or UPDATE. Session and Driver locks remain held until commit.
            await readSession(tx, identity);
            const link = await resolveFinancialDriverLink(tx, identity.authUserId, sessionPrincipal.id);
            if (link.kind !== "driver-auth-link") throw new Error("FIXTURE_SESSION_ACCESS_DENIED");
          } };
        }

        async function sessionCapture(client, identity, input, hooks = {}) {
          return captureAndReserve(client, input, sessionHooks(identity, hooks));
        }
        async function sessionFinalize(client, identity, binding, hooks = {}) {
          return finalize(client, binding, false, sessionHooks(identity, hooks));
        }

        for (const kind of ["capture", "finalize"]) {
          for (const revokeFirst of [true, false]) {
            const activeSession = await enrollSession(first, authA);
            assert.equal((await verifySessionIdentity(activeSession)).kind, "identity-verified");
            await assert.rejects(revokeSession(first, activeSession, "fixture-session-operator", {}, true),
              /FIXTURE_SESSION_REVOCATION_ROLLBACK/);
            assert.equal((await verifySessionIdentity(activeSession)).kind, "identity-verified");

            const sessionLead = await lead("DRIVER");
            const sessionPayment = await payment(sessionLead, "DRIVER_SUBSCRIPTION");
            await assignAttestedOwner(first, sessionPayment, sessionPrincipal, attestation);
            const sessionRequest = { ...captureRequest(sessionPayment), actor_id: principalActor(sessionPrincipal) };
            const before = await financialSnapshot(sessionPayment);
            // A valid session belonging to a different subject is not authority
            // for this owner, even if the reservation identifiers are known.
            await assert.rejects(sessionCapture(second, foreignSession, sessionRequest),
              /FIXTURE_SESSION_ACCESS_DENIED/);
            await assert.rejects(sessionCapture(second, expiredSession, sessionRequest),
              /FIXTURE_SESSION_ACCESS_DENIED/);
            assert.equal((await second.$queryRaw`
              SELECT operation_id FROM fixture_receipt_reservations WHERE operation_id = ${sessionRequest.operation_id}
            `).length, 0);
            let sessionBinding;
            if (kind === "finalize") {
              sessionBinding = (await sessionCapture(first, activeSession, sessionRequest)).binding;
              await createLocal(first, sessionRequest.actor_id, sessionRequest, bytes, sessionPrincipal);
            }

            const operation = hooks => kind === "capture"
              ? sessionCapture(second, activeSession, sessionRequest, hooks)
              : sessionFinalize(second, activeSession, sessionBinding, hooks);
            const revoke = hooks => revokeSession(first, activeSession, "fixture-session-operator", hooks);
            const [holder, waiter] = await (revokeFirst ? raceOnRow(revoke, operation) : raceOnRow(operation, revoke));
            const [revocation, result] = revokeFirst ? [holder, waiter] : [waiter, holder];
            assert.equal(revocation.status, "fulfilled");
            assert.equal(revocation.value.replay, false);
            const stored = await recoveredClient.$queryRaw`
              SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${sessionRequest.operation_id}
            `;
            if (revokeFirst) {
              assert.equal(result.status, "rejected");
              assert.equal(result.reason.message, "FIXTURE_SESSION_ACCESS_DENIED");
              assert.equal(stored.length, kind === "capture" ? 0 : 1);
              if (kind === "finalize") assert.equal(stored[0].committed_at, null);
            } else {
              assert.equal(result.status, "fulfilled");
              assert.equal(result.value.replay, false);
              assert.equal(stored.length, 1);
              if (kind === "capture") checkReservation(stored[0], result.value.binding);
              else assert.equal(stored[0].committed_at.getTime(), result.value.committedAt.getTime());
            }
            assert.deepEqual(await verifySessionIdentity(activeSession, recoveredClient), { kind: "denied", status: 403 });
            assert.equal((await verifySessionIdentity(otherSession, recoveredClient)).kind, "identity-verified");
            await assert.rejects(sessionCapture(recoveredClient, activeSession, sessionRequest), /FIXTURE_SESSION_ACCESS_DENIED/);
            if (sessionBinding) await assert.rejects(sessionFinalize(recoveredClient, activeSession, sessionBinding), /FIXTURE_SESSION_ACCESS_DENIED/);
            if (!revokeFirst) {
              // A distinct still-active session of the SAME owner may replay.
              const replay = kind === "capture"
                ? await sessionCapture(recoveredClient, otherSession, sessionRequest)
                : await sessionFinalize(recoveredClient, otherSession, sessionBinding);
              assert.equal(replay.replay, true);
              if (kind === "finalize") assert.equal(replay.committedAt.getTime(), stored[0].committed_at.getTime());
            }
            assert.deepEqual(await revokeSession(second, activeSession, "fixture-session-operator"),
              { ...revocation.value, replay: true });
            await assert.rejects(revokeSession(second, activeSession, "fixture-other-operator"), /FIXTURE_SESSION_REVOCATION_CONFLICT/);
            await assert.rejects(second.$executeRaw`
              UPDATE fixture_financial_sessions SET revoked_at = NULL, revoked_by = NULL
              WHERE session_id = ${activeSession.sessionId}::uuid
            `, /FIXTURE_SESSION_HISTORY_IMMUTABLE/);
            await assert.rejects(second.$executeRaw`
              DELETE FROM fixture_financial_sessions WHERE session_id = ${activeSession.sessionId}::uuid
            `, /FIXTURE_SESSION_HISTORY_IMMUTABLE/);
            assert.deepEqual(await financialSnapshot(sessionPayment), before);
            await verifyCommission(sessionLead, 0);
          }
        }
        assert.deepEqual(await verifySessionIdentity(expiredSession), { kind: "denied", status: 403 });
        assert.deepEqual(await verifySessionIdentity(foreignSession), { kind: "denied", status: 403 });
        // A committed identity reassignment must serialize against the actual
        // Driver row lock, even when the old bearer still passes fresh Auth.
        for (const kind of ["capture", "finalize"]) {
          for (const linkFirst of [true, false]) {
            const raceLead = await lead("DRIVER");
            const racePayment = await payment(raceLead, "DRIVER_SUBSCRIPTION");
            await assignAttestedOwner(first, racePayment, sessionPrincipal, attestation);
            const raceRequest = { ...captureRequest(racePayment), actor_id: principalActor(sessionPrincipal) };
            const before = await financialSnapshot(racePayment);
            let binding;
            if (kind === "finalize") binding = (await sessionCapture(first, otherSession, raceRequest)).binding;
            const operation = hooks => kind === "capture"
              ? sessionCapture(second, otherSession, raceRequest, hooks)
              : sessionFinalize(second, otherSession, binding, hooks);
            const reassign = hooks => first.$transaction(async tx => {
              if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
              await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: null } });
              await tx.driver.update({ where: { id: linkedA.id }, data: { authUserId: authA } });
              if (hooks.afterEvidence) await hooks.afterEvidence(tx);
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
            const [holder, waiter] = await (linkFirst ? raceOnRow(reassign, operation) : raceOnRow(operation, reassign));
            const [writer, result] = linkFirst ? [holder, waiter] : [waiter, holder];
            assert.equal(writer.status, "fulfilled");
            const rows = await second.$queryRaw`
              SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${raceRequest.operation_id}
            `;
            if (linkFirst) {
              assert.equal(result.status, "rejected");
              assert.equal(result.reason.message, "FIXTURE_SESSION_ACCESS_DENIED");
              assert.equal(rows.length, kind === "capture" ? 0 : 1);
              if (kind === "finalize") assert.equal(rows[0].committed_at, null);
            } else {
              assert.equal(result.status, "fulfilled");
              assert.equal(result.value.replay, false);
              assert.equal(rows.length, 1);
              if (kind === "capture") checkReservation(rows[0], result.value.binding);
              else assert.equal(rows[0].committed_at.getTime(), result.value.committedAt.getTime());
            }
            await assert.rejects(sessionCapture(second, otherSession, raceRequest), /FIXTURE_SESSION_ACCESS_DENIED/);
            if (binding) await assert.rejects(sessionFinalize(second, otherSession, binding), /FIXTURE_SESSION_ACCESS_DENIED/);
            assert.deepEqual(await verifySessionIdentity(otherSession), { kind: "denied", status: 403 });
            assert.deepEqual(await financialSnapshot(racePayment), before);
            await verifyCommission(raceLead, 0);
            // Restore only synthetic fixture links for the next independent case.
            await first.$transaction(async tx => {
              await tx.driver.update({ where: { id: linkedA.id }, data: { authUserId: null } });
              await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: authA } });
            });
            assert.deepEqual(await verifySessionIdentity(otherSession), { kind: "denied", status: 403 });
            await assert.rejects(sessionCapture(second, otherSession, raceRequest), /FIXTURE_SESSION_ACCESS_DENIED/);
            if (binding) await assert.rejects(sessionFinalize(second, otherSession, binding), /FIXTURE_SESSION_ACCESS_DENIED/);
            // Only fresh trusted enrollment can bind the new generation.
            otherSession = await enrollSession(first, authA);
            assert.equal((await verifySessionIdentity(otherSession)).kind, "identity-verified");
          }
        }

        // Expire after the initial session check, while waiting for a real
        // financial row. Do not change the immutable session expiry or mock time.
        for (const kind of ["capture", "finalize", "replay"]) {
          const expiryLead = await lead("DRIVER");
          const expiryPayment = await payment(expiryLead, "DRIVER_SUBSCRIPTION");
          await assignAttestedOwner(first, expiryPayment, sessionPrincipal, attestation);
          const expiryRequest = { ...captureRequest(expiryPayment), actor_id: principalActor(sessionPrincipal) };
          const before = await financialSnapshot(expiryPayment);
          let binding, original;
          if (kind !== "capture") binding = (await sessionCapture(first, otherSession, expiryRequest)).binding;
          if (kind === "replay") original = await sessionFinalize(first, otherSession, binding);
          const expiry = new Date(Date.now() + 2000);
          const expiring = await enrollSession(first, authA, expiry);
          const holdFinancialRow = hooks => first.$transaction(async tx => {
            if (kind === "replay") {
              await tx.$queryRaw`SELECT operation_id FROM fixture_receipt_reservations
                WHERE operation_id = ${expiryRequest.operation_id} FOR UPDATE`;
            } else {
              await tx.$queryRaw`SELECT id FROM payment_evidence
                WHERE id = ${expiryRequest.evidence_id} FOR UPDATE`;
            }
            await hooks.afterEvidence(tx);
            // raceOnRow releases this hook only after observing the waiter.
            // Wait until the database clock has passed the real expiry.
            await tx.$queryRaw`
              SELECT 1::int AS waited FROM pg_sleep(
                GREATEST(0, EXTRACT(EPOCH FROM (${expiry}::timestamptz - clock_timestamp()))) + 0.02
              )
            `;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          const attempt = hooks => {
            const gated = sessionHooks(expiring);
            if (kind === "replay") {
              // Finalization replay waits on the reservation row immediately
              // after the account gate, before any evidence hook is reached.
              gated.afterAccess = hooks.beforeEvidence;
            } else gated.beforeEvidence = hooks.beforeEvidence;
            return kind === "capture"
              ? captureAndReserve(second, expiryRequest, gated)
              : finalize(second, binding, false, gated);
          };
          const [holder, waiter] = await raceOnRow(holdFinancialRow, attempt);
          assert.equal(holder.status, "fulfilled");
          assert.equal(waiter.status, "rejected");
          assert.equal(waiter.reason.message, "FIXTURE_SESSION_ACCESS_DENIED");
          const rows = await second.$queryRaw`
            SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${expiryRequest.operation_id}
          `;
          assert.equal(rows.length, kind === "capture" ? 0 : 1);
          if (kind === "finalize") assert.equal(rows[0].committed_at, null);
          if (kind === "replay") assert.equal(rows[0].committed_at.getTime(), original.committedAt.getTime());
          assert.deepEqual(await financialSnapshot(expiryPayment), before);
          await verifyCommission(expiryLead, 0);
          assert.deepEqual(await verifySessionIdentity(expiring), { kind: "denied", status: 403 });
        }
        console.log("PASS fixture financial identity revalidation: Driver row lock races, expiry after financial waits and replay rollback");
        // Generation advances on every actual link change, not unrelated or
        // no-op updates. Aborted changes must roll back the generation too.
        const generation = async client => (await client.$queryRaw`
          SELECT fixture_identity_generation AS generation FROM drivers WHERE id = ${unlinked.id}
        `)[0].generation;
        const initialGeneration = await generation(first);
        await first.driver.update({ where: { id: unlinked.id }, data: {
          authUserId: authA, fullName: "Fixture unchanged financial link",
        } });
        assert.equal(await generation(second), initialGeneration);
        await assert.rejects(first.$transaction(async tx => {
          await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: null } });
          assert.equal(await generation(tx), initialGeneration + 1n);
          assert.equal(await generation(second), initialGeneration);
          await assert.rejects(readSession(tx, otherSession), /FIXTURE_SESSION_ACCESS_DENIED/);
          throw new Error("FIXTURE_GENERATION_ROLLBACK");
        }), /FIXTURE_GENERATION_ROLLBACK/);
        assert.equal(await generation(second), initialGeneration);
        assert.equal((await verifySessionIdentity(otherSession)).kind, "identity-verified");

        // Explicit reset, forward tampering and row deletion are denied.
        for (const value of [0n, initialGeneration + 1n]) {
          await assert.rejects(second.$executeRaw`
            UPDATE drivers SET fixture_identity_generation = ${value}::bigint WHERE id = ${unlinked.id}
          `, /FIXTURE_IDENTITY_HISTORY_IMMUTABLE/);
        }
        await assert.rejects(second.$executeRaw`
          DELETE FROM drivers WHERE id = ${unlinked.id}
        `, /FIXTURE_IDENTITY_HISTORY_IMMUTABLE/);
        await assert.rejects(second.$executeRaw`
          UPDATE fixture_financial_sessions SET identity_generation = identity_generation + 1,
            revoked_at = clock_timestamp(), revoked_by = 'fixture-tamper'
          WHERE session_id = ${otherSession.sessionId}::uuid
        `, /FIXTURE_SESSION_HISTORY_IMMUTABLE/);

        // Two actual row changes in one transaction restore the exact link
        // but must invalidate the old session even for a historical replay.
        const abaLead = await lead("DRIVER");
        const abaPayment = await payment(abaLead, "DRIVER_SUBSCRIPTION");
        await assignAttestedOwner(first, abaPayment, sessionPrincipal, attestation);
        const abaRequest = { ...captureRequest(abaPayment), actor_id: principalActor(sessionPrincipal) };
        const abaBefore = await financialSnapshot(abaPayment);
        const abaBinding = (await sessionCapture(first, otherSession, abaRequest)).binding;
        const committed = await sessionFinalize(first, otherSession, abaBinding);
        const staleSession = otherSession;
        const writer = hooks => first.$transaction(async tx => {
          if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
          await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: null } });
          await tx.driver.update({ where: { id: unlinked.id }, data: { authUserId: authA } });
          assert.equal(await generation(tx), initialGeneration + 2n);
          if (hooks.afterEvidence) await hooks.afterEvidence(tx);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        const operation = hooks => sessionFinalize(second, staleSession, abaBinding, hooks);
        const [holder, waiter] = await raceOnRow(writer, operation);
        assert.equal(holder.status, "fulfilled");
        assert.equal(waiter.status, "rejected");
        assert.equal(waiter.reason.message, "FIXTURE_SESSION_ACCESS_DENIED");
        assert.equal(await generation(second), initialGeneration + 2n);
        assert.deepEqual(await resolveFinancialDriverLink(second, authA, unlinked.id),
          { kind: "driver-auth-link", authUserId: authA, entityId: unlinked.id });
        assert.deepEqual(await verifySessionIdentity(staleSession), { kind: "denied", status: 403 });
        await assert.rejects(sessionCapture(second, staleSession, abaRequest), /FIXTURE_SESSION_ACCESS_DENIED/);
        await assert.rejects(sessionFinalize(second, staleSession, abaBinding), /FIXTURE_SESSION_ACCESS_DENIED/);
        otherSession = await enrollSession(first, authA);
        assert.notEqual(otherSession.sessionId, staleSession.sessionId);
        assert.equal((await verifySessionIdentity(otherSession)).kind, "identity-verified");
        assert.deepEqual(await sessionFinalize(second, otherSession, abaBinding),
          { replay: true, committedAt: committed.committedAt });
        assert.deepEqual(await financialSnapshot(abaPayment), abaBefore);
        await verifyCommission(abaLead, 0);
        console.log("PASS fixture financial identity generation: ABA denial, immutable generation, rollback and fresh-session replay");
        // Reuse the same local-byte authorization regression for both roles.
        // All identities and bytes are synthetic, and the real file writes
        // remain create-only in the disposable recovery directory.
        async function exerciseSessionFiles({ principal, type, enroll, revoke, hooksFor, errorPattern }) {
          const fileLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
          const filePayment = await payment(fileLead, type);
          await assignAttestedOwner(first, filePayment, principal, attestation);
          const input = { ...captureRequest(filePayment), actor_id: principalActor(principal) };
          const before = await financialSnapshot(filePayment);
          const writer = await enroll(), reader = await enroll(), recovery = await enroll();
          const writerHooks = hooksFor(writer), readerHooks = hooksFor(reader), recoveryHooks = hooksFor(recovery);
          const binding = (await captureAndReserve(first, input, writerHooks)).binding;

          // Revocation before opening bytes must not increment the I/O counters.
          const absent = { ...writer, sessionId: randomUUID() };
          const initial = { reads, writes };
          await assert.rejects(createLocal(second, input.actor_id, input, bytes, principal, { hooks: hooksFor(absent) }), errorPattern);
          await assert.rejects(observeRecovery(second, input.actor_id, input, fs.createReadStream, principal, hooksFor(absent)), errorPattern);
          await assert.rejects(recoverVerified(second, input.actor_id, input, false, principal, { hooks: hooksFor(absent) }), errorPattern);
          await assert.rejects(createLocal(second, "fixture-other-actor", input, bytes, principal, { hooks: writerHooks }), /FIXTURE_RECOVERY_ACCESS_DENIED/);
          assert.deepEqual({ reads, writes }, initial);
          assert.deepEqual(await observeRecovery(second, input.actor_id, input, fs.createReadStream, principal, writerHooks), { state: "MISSING_OBSERVATION" });

          // An actual write can complete before the revoke is observed. No
          // successful response or finalization is allowed in that session.
          await assert.rejects(createLocal(first, input.actor_id, input, bytes, principal, {
            hooks: writerHooks, afterWrite: async () => { await revoke(writer); },
          }), errorPattern);
          assert.equal(writes, initial.writes + 1);
          assert.deepEqual(await fs.promises.readFile(localObject(binding)), bytes);
          const [uncommitted] = await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(uncommitted.committed_at, null);
          const afterWrite = { reads, writes };
          await assert.rejects(recoverVerified(recoveredClient, input.actor_id, input, false, principal, { hooks: writerHooks }), errorPattern);
          await assert.rejects(createLocal(recoveredClient, input.actor_id, input, bytes, principal, { hooks: writerHooks }), errorPattern);
          assert.deepEqual({ reads, writes }, afterWrite);

          // A different active session can read the immutable bytes, but
          // revocation during the stream suppresses observation and commit.
          await assert.rejects(recoverVerified(first, input.actor_id, input, false, principal, {
            hooks: readerHooks, open: async function* (filename) {
              const data = await fs.promises.readFile(filename);
              await revoke(reader);
              yield data;
            },
          }), errorPattern);
          const [stillPending] = await recoveredClient.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(stillPending.committed_at, null);
          const afterRead = { reads, writes };
          await assert.rejects(observeRecovery(recoveredClient, input.actor_id, input, fs.createReadStream, principal, readerHooks), errorPattern);
          await assert.rejects(recoverVerified(recoveredClient, input.actor_id, input, false, principal, { hooks: readerHooks }), errorPattern);
          assert.deepEqual({ reads, writes }, afterRead);

          // Recover only using a fresh authorized session and exact bytes.
          // A duplicate create must never overwrite the retained object.
          await assert.rejects(createLocal(recoveredClient, input.actor_id, input, bytes, principal, { hooks: recoveryHooks }),
            error => error.code === "EEXIST");
          assert.deepEqual(await fs.promises.readFile(localObject(binding)), bytes);
          const observed = await observeRecovery(recoveredClient, input.actor_id, input, fs.createReadStream, principal, recoveryHooks);
          assert.equal(observed.state, "VERIFIED_UNBOUND");
          assert.deepEqual(observed.binding, binding);
          await assert.rejects(recoverVerified(recoveredClient, input.actor_id, input, true, principal, { hooks: recoveryHooks }), /FIXTURE_BEFORE_COMMIT/);
          const completed = await recoverVerified(recoveredClient, input.actor_id, input, false, principal, { hooks: recoveryHooks });
          assert.equal(completed.replay, false);
          assert.deepEqual(await recoverVerified(second, input.actor_id, input, false, principal, { hooks: recoveryHooks }),
            { replay: true, committedAt: completed.committedAt });
          await assert.rejects(recoverVerified(second, input.actor_id, input, false, principal, { hooks: writerHooks }), errorPattern);
          assert.deepEqual(await financialSnapshot(filePayment), before);
          await verifyCommission(fileLead, 0);
        }

        // Server-mediated, disposable one-attempt capability. Never a
        // provider signed URL, and no plaintext token is persisted.
        const { randomBytes: capabilityRandom, createHash: capabilityHash } = require("node:crypto");
        const hashCapability = token => capabilityHash("sha256").update(token).digest("hex");
        await sql(`CREATE TABLE fixture_receipt_capabilities (
          token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),
          session_id uuid NOT NULL, auth_user_id uuid NOT NULL,
          actor_id text NOT NULL, operation_id text NOT NULL REFERENCES fixture_receipt_reservations(operation_id),
          object_key text NOT NULL, purpose text NOT NULL CHECK (purpose IN ('CREATE', 'OBSERVE', 'RECOVER')),
          expires_at timestamptz NOT NULL, consumed_at timestamptz,
          CHECK (consumed_at IS NULL OR consumed_at < expires_at)
        )`);
        await sql(`CREATE FUNCTION fixture_receipt_capability_guard() RETURNS trigger LANGUAGE plpgsql AS $receipt_capability$
          BEGIN
            IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'FIXTURE_CAPABILITY_IMMUTABLE'; END IF;
            IF OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL OR
              ROW(OLD.token_hash, OLD.session_id, OLD.auth_user_id, OLD.actor_id, OLD.operation_id,
                OLD.object_key, OLD.purpose, OLD.expires_at)
              IS DISTINCT FROM ROW(NEW.token_hash, NEW.session_id, NEW.auth_user_id, NEW.actor_id, NEW.operation_id,
                NEW.object_key, NEW.purpose, NEW.expires_at)
            THEN RAISE EXCEPTION 'FIXTURE_CAPABILITY_IMMUTABLE'; END IF;
            RETURN NEW;
          END;
          $receipt_capability$`);
        await sql(`CREATE TRIGGER fixture_receipt_capability_guard BEFORE UPDATE OR DELETE ON fixture_receipt_capabilities
          FOR EACH ROW EXECUTE FUNCTION fixture_receipt_capability_guard()`);
        const denyCapability = () => new Error("FIXTURE_CAPABILITY_DENIED");
        function capabilityShape(purpose, ttl) {
          if (!["CREATE", "OBSERVE", "RECOVER"].includes(purpose) ||
              !Number.isInteger(ttl) || ttl < 1 || ttl > 30) throw denyCapability();
        }
        // The identity and hooks are server-created together by the fixture
        // adapter, never taken from capability token or request fields.
        async function issueCapability(client, principal, identity, hooksFor, request, purpose, ttl = 30) {
          capabilityShape(purpose, ttl);
          const token = capabilityRandom(32).toString("hex"), hash = hashCapability(token);
          const hooks = hooksFor(identity);
          await client.$transaction(async tx => {
            await lockPrincipalAccess(tx, hooks);
            const binding = await loadRecoveryBinding(tx, request.actor_id, request, principal);
            localObject(binding);
            await tx.$executeRaw`
              INSERT INTO fixture_receipt_capabilities
                (token_hash, session_id, auth_user_id, actor_id, operation_id, object_key, purpose, expires_at)
              VALUES (${hash}, ${identity.sessionId}::uuid, ${identity.authUserId}::uuid, ${binding.actor_id},
                ${binding.operation_id}, ${binding.object_key}, ${purpose}, clock_timestamp() + ${ttl}::int * interval '1 second')
            `;
            await hooks.beforeResult(tx);
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          return token;
        }
        async function consumeCapability(client, principal, identity, hooksFor, request, purpose, token) {
          capabilityShape(purpose, 1);
          if (typeof token !== "string" || token.length !== 64 || !/^[a-f0-9]{64}$/.test(token))
            throw denyCapability();
          const hash = hashCapability(token), hooks = hooksFor(identity);
          await client.$transaction(async tx => {
            // Session and identity locks precede account and capability locks.
            // No file operation is performed in this transaction.
            await lockPrincipalAccess(tx, hooks);
            const binding = await loadRecoveryBinding(tx, request.actor_id, request, principal);
            const [row] = await tx.$queryRaw`
              SELECT * FROM fixture_receipt_capabilities WHERE token_hash = ${hash} FOR UPDATE
            `;
            if (!row || row.consumed_at || row.session_id !== identity.sessionId ||
                row.auth_user_id !== identity.authUserId || row.actor_id !== binding.actor_id ||
                row.operation_id !== binding.operation_id || row.object_key !== binding.object_key ||
                row.purpose !== purpose) throw denyCapability();
            await hooks.beforeResult(tx);
            // Evaluate expiration after the exclusive lock wait. Use one
            // DB clock value for the predicate and recorded consumption time.
            const changed = await tx.$executeRaw`
              WITH tick AS (SELECT clock_timestamp() AS at)
              UPDATE fixture_receipt_capabilities SET consumed_at = tick.at FROM tick
              WHERE token_hash = ${hash} AND consumed_at IS NULL AND expires_at > tick.at
            `;
            if (changed !== 1) throw denyCapability();
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          // Only the winning internal invocation receives these hooks. A
          // consumed token is never accepted again from the caller.
          return { ...hooks, async beforeResult(tx) {
            await hooks.beforeResult(tx);
            const [valid] = await tx.$queryRaw`
              SELECT (consumed_at IS NOT NULL AND expires_at > clock_timestamp()) AS active
              FROM fixture_receipt_capabilities WHERE token_hash = ${hash}
            `;
            if (valid?.active !== true) throw denyCapability();
          } };
        }
        async function useCapability(client, principal, identity, hooksFor, request, purpose, token, options = {}) {
          const hooks = await consumeCapability(client, principal, identity, hooksFor, request, purpose, token);
          if (options.afterConsume) await options.afterConsume();
          if (purpose === "CREATE") return createLocal(client, request.actor_id, request, options.content || bytes,
            principal, { hooks, afterWrite: options.afterWrite });
          if (purpose === "OBSERVE") return observeRecovery(client, request.actor_id, request, options.open || fs.createReadStream,
            principal, hooks);
          return recoverVerified(client, request.actor_id, request, false, principal, { hooks, open: options.open });
        }
        async function exerciseCapabilities({ principal, type, enroll, revoke, hooksFor, errorPattern }) {
          const fileLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
          const filePayment = await payment(fileLead, type);
          await assignAttestedOwner(first, filePayment, principal, attestation);
          const input = { ...captureRequest(filePayment), actor_id: principalActor(principal) };
          const before = await financialSnapshot(filePayment);
          const session = await enroll(), another = await enroll(), revoked = await enroll();
          const binding = (await captureAndReserve(first, input, hooksFor(session))).binding;
          const issue = (identity, purpose, ttl = 30) => issueCapability(first, principal, identity, hooksFor, input, purpose, ttl);
          const use = (client, identity, purpose, token, options = {}, request = input) =>
            useCapability(client, principal, identity, hooksFor, request, purpose, token, options);
          const stored = async token => (await second.$queryRaw`
            SELECT * FROM fixture_receipt_capabilities WHERE token_hash = ${hashCapability(token)}
          `)[0];
          const create = await issue(session, "CREATE");
          const initial = { reads, writes };
          await assert.rejects(use(second, another, "CREATE", create), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(use(second, session, "OBSERVE", create), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(use(second, session, "RECOVER", create), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(use(second, session, "CREATE", "x".repeat(64)), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(use(second, session, "CREATE", capabilityRandom(32).toString("hex")), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(use(second, session, "CREATE", create, {}, { ...input, object_key: createReceiptObjectIdentity().key }),
            /FIXTURE_RESERVATION_CONFLICT/);
          assert.deepEqual({ reads, writes }, initial);
          assert.equal((await stored(create)).consumed_at, null);
          assert.notEqual((await stored(create)).token_hash, create);
          await assert.rejects(issue(session, "DELETE"), /FIXTURE_CAPABILITY_DENIED/);
          await assert.rejects(issue(session, "CREATE", 31), /FIXTURE_CAPABILITY_DENIED/);
          // One durable consumption even with two independent clients.
          const attempts = await Promise.allSettled([use(first, session, "CREATE", create), use(second, session, "CREATE", create)]);
          assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
          assert.equal(attempts.find(x => x.status === "rejected").reason.message, "FIXTURE_CAPABILITY_DENIED");
          assert.equal(writes, initial.writes + 1);
          assert.ok((await stored(create)).consumed_at instanceof Date);
          assert.deepEqual(await fs.promises.readFile(localObject(binding)), bytes);
          await assert.rejects(second.$executeRaw`
            UPDATE fixture_receipt_capabilities SET consumed_at = NULL WHERE token_hash = ${hashCapability(create)}
          `, /FIXTURE_CAPABILITY_IMMUTABLE/);
          const waitExpiry = token => second.$queryRaw`
            SELECT 1::int AS waited FROM pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM
              ((SELECT expires_at FROM fixture_receipt_capabilities WHERE token_hash = ${hashCapability(token)}) - clock_timestamp()))) + 0.02)
          `;
          const observe = await issue(session, "OBSERVE", 1);
          await waitExpiry(observe);
          const preExpired = { reads, writes };
          await assert.rejects(use(second, session, "OBSERVE", observe), /FIXTURE_CAPABILITY_DENIED/);
          assert.equal((await stored(observe)).consumed_at, null);
          assert.deepEqual({ reads, writes }, preExpired);

          const revokedToken = await issue(revoked, "OBSERVE");
          await revoke(revoked);
          await assert.rejects(use(second, revoked, "OBSERVE", revokedToken), errorPattern);
          assert.equal((await stored(revokedToken)).consumed_at, null);
          const late = await enroll(), lateToken = await issue(late, "RECOVER");
          // A revoke after consumption but before I/O still denies at the
          // existing session gate. Consumption remains durable.
          await assert.rejects(use(first, late, "RECOVER", lateToken, { afterConsume: () => revoke(late) }), errorPattern);
          assert.ok((await stored(lateToken)).consumed_at instanceof Date);
          assert.deepEqual({ reads, writes }, preExpired);
          const expiresBeforeIO = await issue(session, "OBSERVE", 2);
          await assert.rejects(use(first, session, "OBSERVE", expiresBeforeIO, {
            afterConsume: () => waitExpiry(expiresBeforeIO),
          }), /FIXTURE_CAPABILITY_DENIED/);
          assert.ok((await stored(expiresBeforeIO)).consumed_at instanceof Date);
          assert.deepEqual({ reads, writes }, preExpired);
          const expiresDuringRead = await issue(session, "RECOVER", 2);
          await assert.rejects(use(first, session, "RECOVER", expiresDuringRead, {
            open: async function* (filename) {
              const data = await fs.promises.readFile(filename);
              await waitExpiry(expiresDuringRead);
              yield data;
            },
          }), /FIXTURE_CAPABILITY_DENIED/);
          assert.ok((await stored(expiresDuringRead)).consumed_at instanceof Date);
          const [pending] = await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(pending.committed_at, null);
          const failedRead = await issue(session, "OBSERVE");
          await assert.rejects(use(first, session, "OBSERVE", failedRead, {
            open: async function* () { throw Object.assign(new Error("fixture I/O"), { code: "EIO" }); },
          }), /fixture I\/O/);
          assert.ok((await stored(failedRead)).consumed_at instanceof Date);
          await assert.rejects(use(second, session, "OBSERVE", failedRead), /FIXTURE_CAPABILITY_DENIED/);
          const recovery = await issue(another, "RECOVER");
          const completed = await use(recoveredClient, another, "RECOVER", recovery);
          assert.equal(completed.replay, false);
          await assert.rejects(use(second, another, "RECOVER", recovery), /FIXTURE_CAPABILITY_DENIED/);
          const replayToken = await issue(another, "RECOVER");
          assert.deepEqual(await use(second, another, "RECOVER", replayToken), { replay: true, committedAt: completed.committedAt });
          assert.deepEqual(await financialSnapshot(filePayment), before);
          await verifyCommission(fileLead, 0);
        }

        // Versioned local-object rehearsal. The registry models a trusted
        // provider's version identity; direct filesystem mutation is outside
        // that trust boundary. Every version uses a distinct create-only path.
        const versionRoot = path.join(recoveryRoot, "versions");
        await fs.promises.mkdir(versionRoot);
        await sql(`CREATE TABLE fixture_object_versions (
          version_id uuid PRIMARY KEY,
          operation_id text NOT NULL REFERENCES fixture_receipt_reservations(operation_id),
          object_key text NOT NULL, digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
          size_bytes integer NOT NULL CHECK (size_bytes > 0),
          UNIQUE (operation_id, version_id)
        )`);
        await sql(`CREATE TABLE fixture_object_heads (
          operation_id text PRIMARY KEY REFERENCES fixture_receipt_reservations(operation_id),
          version_id uuid NOT NULL, generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
          FOREIGN KEY (operation_id, version_id) REFERENCES fixture_object_versions(operation_id, version_id)
        )`);
        await sql(`CREATE TABLE fixture_object_commitments (
          operation_id text PRIMARY KEY REFERENCES fixture_receipt_reservations(operation_id),
          version_id uuid NOT NULL, generation bigint NOT NULL,
          FOREIGN KEY (operation_id, version_id) REFERENCES fixture_object_versions(operation_id, version_id)
        )`);
        await sql(`CREATE FUNCTION fixture_object_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $object_history$
          BEGIN RAISE EXCEPTION 'FIXTURE_OBJECT_HISTORY_IMMUTABLE'; END;
          $object_history$`);
        for (const table of ["fixture_object_versions", "fixture_object_commitments"]) {
          await sql("CREATE TRIGGER fixture_object_history_guard BEFORE UPDATE OR DELETE ON " + table +
            " FOR EACH ROW EXECUTE FUNCTION fixture_object_history_immutable()");
        }
        await sql(`CREATE FUNCTION fixture_object_head_generation() RETURNS trigger LANGUAGE plpgsql AS $object_head$
          BEGIN
            IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'FIXTURE_OBJECT_HISTORY_IMMUTABLE'; END IF;
            IF TG_OP = 'INSERT' THEN
              IF NEW.generation <> 0 THEN RAISE EXCEPTION 'FIXTURE_OBJECT_HISTORY_IMMUTABLE'; END IF;
              RETURN NEW;
            END IF;
            IF NEW.operation_id IS DISTINCT FROM OLD.operation_id OR NEW.generation IS DISTINCT FROM OLD.generation
            THEN RAISE EXCEPTION 'FIXTURE_OBJECT_HISTORY_IMMUTABLE'; END IF;
            IF NEW.version_id IS DISTINCT FROM OLD.version_id THEN NEW.generation := OLD.generation + 1; END IF;
            RETURN NEW;
          END;
          $object_head$`);
        await sql(`CREATE TRIGGER fixture_object_head_guard BEFORE INSERT OR UPDATE OR DELETE ON fixture_object_heads
          FOR EACH ROW EXECUTE FUNCTION fixture_object_head_generation()`);
        const versionDenied = () => new Error("FIXTURE_OBJECT_VERSION_CHANGED");
        function versionPath(id) {
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw versionDenied();
          return path.join(versionRoot, id);
        }
        async function stageVersion(client, binding, content) {
          // Trusted fixture writer only. Register the actual measured bytes,
          // never a client-supplied digest; no DB lock across file I/O.
          const id = randomUUID(), actual = await measureReceiptBytes((async function* () { yield content; })(), 1024);
          await fs.promises.writeFile(versionPath(id), content, { flag: "wx" });
          await client.$executeRaw`
            INSERT INTO fixture_object_versions (version_id, operation_id, object_key, digest, size_bytes)
            VALUES (${id}::uuid, ${binding.operation_id}, ${binding.object_key}, ${actual.sha256}, ${actual.size}::int)
          `;
          return id;
        }
        async function readVersion(client, binding) {
          const [row] = await client.$queryRaw`
            SELECT h.version_id, h.generation, v.object_key, v.digest, v.size_bytes
            FROM fixture_object_heads h JOIN fixture_object_versions v
              ON v.operation_id = h.operation_id AND v.version_id = h.version_id
            WHERE h.operation_id = ${binding.operation_id}
          `;
          if (!row || row.object_key !== binding.object_key) throw versionDenied();
          return row;
        }
        async function observeVersion(client, principal, input, hooks) {
          const binding = await checkLocalAccess(client, input.actor_id, input, principal, hooks);
          const version = await readVersion(client, binding);
          const actual = await measureReceiptBytes(fs.createReadStream(versionPath(version.version_id)), 1024);
          assertReceiptBytesMatch(actual, { size: version.size_bytes, sha256: version.digest });
          assertReceiptBytesMatch(actual, { size: binding.size_bytes, sha256: binding.digest });
          await checkLocalAccess(client, input.actor_id, input, principal, hooks);
          return { binding, version };
        }
        async function finishVersion(client, observed, hooks, raceHooks = {}, fail = false) {
          // Finalization already owns the reservation row. The version head
          // is locked at the result boundary; publishers only lock the head
          // and must stage versions before entering their head transaction.
          return finalize(client, observed.binding, fail, { ...hooks, async beforeResult(tx, result) {
            await hooks.beforeResult(tx);
            if (raceHooks.beforeEvidence) await raceHooks.beforeEvidence(tx);
            const [head] = await tx.$queryRaw`
              SELECT version_id, generation FROM fixture_object_heads
              WHERE operation_id = ${observed.binding.operation_id} FOR SHARE
            `;
            if (!head || head.version_id !== observed.version.version_id ||
                head.generation !== observed.version.generation) throw versionDenied();
            const current = await readVersion(tx, observed.binding);
            if (!require("node:util").isDeepStrictEqual(current, observed.version) ||
                current.digest !== observed.binding.digest || current.size_bytes !== observed.binding.size_bytes)
              throw versionDenied();
            // Historical financial commits without version proof must not
            // be relabeled retroactively. Only a fresh finalization inserts.
            if (!result.replay) {
              const inserted = await tx.$executeRaw`
                INSERT INTO fixture_object_commitments (operation_id, version_id, generation)
                VALUES (${observed.binding.operation_id}, ${head.version_id}::uuid, ${head.generation}::bigint)
                ON CONFLICT (operation_id) DO NOTHING
              `;
              if (inserted !== 1) throw versionDenied();
            }
            const [commitment] = await tx.$queryRaw`
              SELECT version_id, generation FROM fixture_object_commitments
              WHERE operation_id = ${observed.binding.operation_id}
            `;
            if (!require("node:util").isDeepStrictEqual(commitment, head)) throw versionDenied();
            if (raceHooks.afterEvidence) await raceHooks.afterEvidence(tx);
            await hooks.beforeResult(tx);
          } });
        }
        async function exerciseObjectVersions({ principal, type, enroll, hooksFor }) {
          // A prior synthetic legacy commitment has no version proof. Even
          // an exact matching object must not manufacture historical proof.
          const legacyLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
          const legacyPayment = await payment(legacyLead, type);
          await assignAttestedOwner(first, legacyPayment, principal, attestation);
          const legacyInput = { ...captureRequest(legacyPayment), actor_id: principalActor(principal) };
          const legacyBefore = await financialSnapshot(legacyPayment);
          const legacyIdentity = await enroll(), legacyHooks = hooksFor(legacyIdentity);
          const legacyBinding = (await captureAndReserve(first, legacyInput, legacyHooks)).binding;
          const legacyVersion = await stageVersion(first, legacyBinding, bytes);
          await first.$executeRaw`
            INSERT INTO fixture_object_heads (operation_id, version_id) VALUES (${legacyBinding.operation_id}, ${legacyVersion}::uuid)
          `;
          const legacyCommit = await finalize(first, legacyBinding, false, legacyHooks);
          const legacyToken = await issueCapability(first, principal, legacyIdentity, hooksFor, legacyInput, "RECOVER");
          const legacyGranted = await consumeCapability(second, principal, legacyIdentity, hooksFor, legacyInput, "RECOVER", legacyToken);
          const legacyObserved = await observeVersion(second, principal, legacyInput, legacyGranted);
          await assert.rejects(finishVersion(second, legacyObserved, legacyGranted), /FIXTURE_OBJECT_VERSION_CHANGED/);
          assert.equal((await second.$queryRaw`
            SELECT operation_id FROM fixture_object_commitments WHERE operation_id = ${legacyInput.operation_id}
          `).length, 0);
          const [legacyStored] = await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${legacyInput.operation_id}
          `;
          assert.equal(legacyStored.committed_at.getTime(), legacyCommit.committedAt.getTime());
          assert.deepEqual(await financialSnapshot(legacyPayment), legacyBefore);
          await verifyCommission(legacyLead, 0);
          for (const writerFirst of [true, false]) {
            const fixtureLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
            const fixturePayment = await payment(fixtureLead, type);
            await assignAttestedOwner(first, fixturePayment, principal, attestation);
            const input = { ...captureRequest(fixturePayment), actor_id: principalActor(principal) };
            const before = await financialSnapshot(fixturePayment);
            const identity = await enroll(), hooks = hooksFor(identity);
            const binding = (await captureAndReserve(first, input, hooks)).binding;
            const original = await stageVersion(first, binding, bytes);
            const alternate = await stageVersion(first, binding, bytes);
            const corrupt = await stageVersion(first, binding, Buffer.from("other receipt"));
            await first.$executeRaw`
              INSERT INTO fixture_object_heads (operation_id, version_id) VALUES (${binding.operation_id}, ${original}::uuid)
            `;
            const publish = async (tx, id) => tx.$executeRaw`
              UPDATE fixture_object_heads SET version_id = ${id}::uuid WHERE operation_id = ${binding.operation_id}
            `;
            const observe = async () => {
              const token = await issueCapability(first, principal, identity, hooksFor, input, "RECOVER");
              const granted = await consumeCapability(second, principal, identity, hooksFor, input, "RECOVER", token);
              return { observed: await observeVersion(second, principal, input, granted), granted };
            };
            await publish(first, corrupt);
            await assert.rejects(observe());
            await publish(first, original);
            const initial = await observe();
            // A same-byte replacement has a distinct version. ABA back to
            // the original version also changes the head generation.
            await first.$transaction(async tx => { await publish(tx, alternate); await publish(tx, original); });
            await assert.rejects(finishVersion(second, initial.observed, initial.granted), /FIXTURE_OBJECT_VERSION_CHANGED/);
            const current = await observe();
            await assert.rejects(finishVersion(second, current.observed, current.granted, {}, true), /FIXTURE_BEFORE_COMMIT/);
            assert.equal((await second.$queryRaw`
              SELECT operation_id FROM fixture_object_commitments WHERE operation_id = ${input.operation_id}
            `).length, 0);
            const raced = await observe();
            const writer = raceHooks => first.$transaction(async tx => {
              if (raceHooks.beforeEvidence) await raceHooks.beforeEvidence(tx);
              await publish(tx, alternate);
              if (raceHooks.afterEvidence) await raceHooks.afterEvidence(tx);
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
            const operation = raceHooks => finishVersion(second, raced.observed, raced.granted, raceHooks);
            const [h, w] = await (writerFirst ? raceOnRow(writer, operation) : raceOnRow(operation, writer));
            const [changed, result] = writerFirst ? [h, w] : [w, h];
            assert.equal(changed.status, "fulfilled");
            let committed;
            if (writerFirst) {
              assert.equal(result.status, "rejected");
              assert.equal(result.reason.message, "FIXTURE_OBJECT_VERSION_CHANGED");
              const [pending] = await second.$queryRaw`
                SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
              `;
              assert.equal(pending.committed_at, null);
              const fresh = await observe();
              committed = await finishVersion(recoveredClient, fresh.observed, fresh.granted);
              const replay = await observe();
              assert.deepEqual(await finishVersion(second, replay.observed, replay.granted),
                { replay: true, committedAt: committed.committedAt });
            } else {
              assert.equal(result.status, "fulfilled");
              committed = result.value;
              // Do not relabel committed history to a new current version.
              const fresh = await observe();
              await assert.rejects(finishVersion(second, fresh.observed, fresh.granted), /FIXTURE_OBJECT_VERSION_CHANGED/);
            }
            assert.equal(committed.replay, false);
            const [history] = await second.$queryRaw`
              SELECT version_id, generation FROM fixture_object_commitments WHERE operation_id = ${input.operation_id}
            `;
            assert.equal(history.version_id, writerFirst ? alternate : original);
            const [stored] = await second.$queryRaw`
              SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
            `;
            assert.equal(stored.committed_at.getTime(), committed.committedAt.getTime());
            await assert.rejects(second.$executeRaw`
              UPDATE fixture_object_commitments SET version_id = ${corrupt}::uuid WHERE operation_id = ${input.operation_id}
            `, /FIXTURE_OBJECT_HISTORY_IMMUTABLE/);
            await assert.rejects(second.$executeRaw`
              UPDATE fixture_object_heads SET generation = generation + 1 WHERE operation_id = ${input.operation_id}
            `, /FIXTURE_OBJECT_HISTORY_IMMUTABLE/);
            assert.deepEqual(await fs.promises.readFile(versionPath(original)), bytes);
            assert.deepEqual(await fs.promises.readFile(versionPath(alternate)), bytes);
            assert.deepEqual(await financialSnapshot(fixturePayment), before);
            await verifyCommission(fixtureLead, 0);
          }
        }
        // Durable pre-I/O staging intent. A version with no such record
        // has no recovery provenance, even if its bytes happen to match.
        await sql(`CREATE TABLE fixture_object_staging (
          version_id uuid PRIMARY KEY,
          operation_id text NOT NULL REFERENCES fixture_receipt_reservations(operation_id),
          actor_id text NOT NULL, object_key text NOT NULL,
          digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
          size_bytes integer NOT NULL CHECK (size_bytes > 0),
          created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )`);
        await sql(`CREATE TRIGGER fixture_object_staging_guard BEFORE UPDATE OR DELETE ON fixture_object_staging
          FOR EACH ROW EXECUTE FUNCTION fixture_object_history_immutable()`);
        async function allocateStage(client, principal, input, hooks) {
          const id = randomUUID();
          await client.$transaction(async tx => {
            await lockPrincipalAccess(tx, hooks);
            const binding = await loadRecoveryBinding(tx, input.actor_id, input, principal);
            localObject(binding);
            await tx.$executeRaw`
              INSERT INTO fixture_object_staging (version_id, operation_id, actor_id, object_key, digest, size_bytes)
              VALUES (${id}::uuid, ${binding.operation_id}, ${binding.actor_id}, ${binding.object_key},
                ${binding.digest}, ${binding.size_bytes}::int)
            `;
            await hooks.beforeResult(tx);
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          return id;
        }
        async function stageSnapshot(client, id) {
          const [row] = await client.$queryRaw`
            SELECT s.version_id, s.operation_id, s.actor_id, s.object_key, s.digest, s.size_bytes, s.created_at,
              v.version_id IS NOT NULL AS registered,
              (v.version_id IS NULL OR (v.operation_id = s.operation_id AND v.object_key = s.object_key
                AND v.digest = s.digest AND v.size_bytes = s.size_bytes)) AS metadata_matches,
              (h.version_id IS NOT NULL) AS published,
              (c.version_id IS NOT NULL) AS committed
            FROM fixture_object_staging s
            LEFT JOIN fixture_object_versions v ON v.version_id = s.version_id
            LEFT JOIN fixture_object_heads h ON h.operation_id = s.operation_id AND h.version_id = s.version_id
            LEFT JOIN fixture_object_commitments c ON c.operation_id = s.operation_id AND c.version_id = s.version_id
            WHERE s.version_id = ${id}::uuid
          `;
          return row;
        }
        async function measureStage(id) {
          try {
            const actual = await measureReceiptBytes(fs.createReadStream(versionPath(id)), 1024);
            return { kind: "PRESENT", digest: actual.sha256, size: actual.size };
          } catch (error) {
            if (error.code === "ENOENT") return { kind: "MISSING" };
            // Unknown I/O outcome is never an assertion of absence.
            return { kind: "UNVERIFIABLE" };
          }
        }
        async function inspectStage(client, id) {
          // Point-in-time observations only; not an inventory scan or a
          // deletion/publish authorization. No financial writes.
          const row = await stageSnapshot(client, id);
          const actual = await measureStage(id);
          if (!row) {
            const [known] = await client.$queryRaw`
              SELECT version_id FROM fixture_object_versions WHERE version_id = ${id}::uuid
            `;
            return known ? "LEGACY_VERSION_UNCLASSIFIED" :
              actual.kind === "PRESENT" ? "UNATTRIBUTED_BYTES" :
              actual.kind === "MISSING" ? "UNKNOWN_ABSENT" : "UNKNOWN_IO";
          }
          if (!row.metadata_matches) return "REGISTRY_MISMATCH";
          if (actual.kind === "UNVERIFIABLE") return "UNKNOWN_IO";
          if (actual.kind === "MISSING") return row.committed ? "COMMITTED_BYTES_MISSING" :
            row.registered ? "REGISTERED_BYTES_MISSING" : "AWAITING_BYTES";
          if (actual.digest !== row.digest || actual.size !== row.size_bytes)
            return row.committed ? "COMMITTED_BYTES_MISMATCH" : "INCOMPLETE_OR_MISMATCH";
          if (row.committed) return "COMMITTED_VERIFIED";
          if (row.published) return "PUBLISHED_VERIFIED";
          return row.registered ? "REGISTERED_UNPUBLISHED" : "VERIFIED_UNREGISTERED";
        }
        const stageDenied = () => new Error("FIXTURE_STAGE_RECOVERY_DENIED");
        async function registerVerifiedStage(client, principal, input, id, hooks, fail = false, lease = null) {
          const binding = await checkLocalAccess(client, input.actor_id, input, principal, hooks);
          const row = await stageSnapshot(client, id);
          if (!row || row.operation_id !== binding.operation_id || row.actor_id !== binding.actor_id ||
              row.object_key !== binding.object_key || row.digest !== binding.digest ||
              row.size_bytes !== binding.size_bytes || !row.metadata_matches) throw stageDenied();
          await assertStageLease(client, id, lease);
          const actual = await measureStage(id);
          if (actual.kind !== "PRESENT" || actual.digest !== row.digest || actual.size !== row.size_bytes)
            throw stageDenied();
          // No locks held across measurement. Serialize only registration
          // of the same immutable attempt, never allocate another version.
          return client.$transaction(async tx => {
            await lockPrincipalAccess(tx, hooks);
            await loadRecoveryBinding(tx, input.actor_id, input, principal);
            const [locked] = await tx.$queryRaw`
              SELECT version_id FROM fixture_object_staging WHERE version_id = ${id}::uuid FOR UPDATE
            `;
            if (!locked) throw stageDenied();
            await assertStageLease(tx, id, lease, true);
            const current = await stageSnapshot(tx, id);
            if (!current || !current.metadata_matches ||
                !["operation_id", "actor_id", "object_key", "digest", "size_bytes"].every(k => current[k] === row[k]))
              throw stageDenied();
            const inserted = await tx.$executeRaw`
              INSERT INTO fixture_object_versions (version_id, operation_id, object_key, digest, size_bytes)
              VALUES (${id}::uuid, ${row.operation_id}, ${row.object_key}, ${row.digest}, ${row.size_bytes}::int)
              ON CONFLICT (version_id) DO NOTHING
            `;
            const registered = await stageSnapshot(tx, id);
            if (!registered?.registered || !registered.metadata_matches) throw stageDenied();
            await hooks.beforeResult(tx);
            await assertStageLease(tx, id, lease, true);
            if (fail) throw new Error("FIXTURE_STAGE_ROLLBACK");
            return { versionId: id, replay: inserted === 0 };
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }
        async function exerciseInterruptedStages({ principal, type, enroll, hooksFor }) {
          const stagedLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
          const stagedPayment = await payment(stagedLead, type);
          await assignAttestedOwner(first, stagedPayment, principal, attestation);
          const input = { ...captureRequest(stagedPayment), actor_id: principalActor(principal) };
          const before = await financialSnapshot(stagedPayment);
          const identity = await enroll(), hooks = hooksFor(identity);
          const binding = (await captureAndReserve(first, input, hooks)).binding;
          const allocate = () => allocateStage(first, principal, input, hooks);
          const inspect = id => inspectStage(recoveredClient, id);
          const recover = async (client, id, fail = false) => {
            const token = await issueCapability(first, principal, identity, hooksFor, input, "RECOVER");
            const granted = await consumeCapability(client, principal, identity, hooksFor, input, "RECOVER", token);
            return registerVerifiedStage(client, principal, input, id, granted, fail);
          };
          // Simulate a process stopping before writing, then after writing
          // only a prefix. Neither observation permits registration.
          const absent = await allocate(), partial = await allocate(), complete = await allocate();
          assert.equal(await inspect(absent), "AWAITING_BYTES");
          await assert.rejects(recover(second, absent), /FIXTURE_STAGE_RECOVERY_DENIED/);
          await fs.promises.writeFile(versionPath(partial), bytes.subarray(0, 3), { flag: "wx" });
          assert.equal(await inspect(partial), "INCOMPLETE_OR_MISMATCH");
          await assert.rejects(recover(second, partial), /FIXTURE_STAGE_RECOVERY_DENIED/);
          const unknown = randomUUID();
          await fs.promises.writeFile(versionPath(unknown), bytes, { flag: "wx" });
          assert.equal(await inspect(unknown), "UNATTRIBUTED_BYTES");
          await assert.rejects(recover(second, unknown), /FIXTURE_STAGE_RECOVERY_DENIED/);
          // Full bytes persisted but registration acknowledgement was lost.
          await fs.promises.writeFile(versionPath(complete), bytes, { flag: "wx" });
          assert.equal(await inspect(complete), "VERIFIED_UNREGISTERED");
          await assert.rejects(recover(second, complete, true), /FIXTURE_STAGE_ROLLBACK/);
          assert.equal(await inspect(complete), "VERIFIED_UNREGISTERED");
          const results = await Promise.all([recover(second, complete), recover(recoveredClient, complete)]);
          assert.equal(results.filter(r => !r.replay).length, 1);
          assert.equal(results.filter(r => r.replay).length, 1);
          assert.ok(results.every(r => r.versionId === complete));
          assert.equal(await inspect(complete), "REGISTERED_UNPUBLISHED");
          assert.equal((await second.$queryRaw`
            SELECT operation_id FROM fixture_object_heads WHERE operation_id = ${input.operation_id}
          `).length, 0);
          assert.equal((await second.$queryRaw`
            SELECT operation_id FROM fixture_object_commitments WHERE operation_id = ${input.operation_id}
          `).length, 0);
          const [pending] = await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(pending.committed_at, null);
          assert.deepEqual(await fs.promises.readFile(versionPath(unknown)), bytes);
          assert.deepEqual(await fs.promises.readFile(versionPath(partial)), bytes.subarray(0, 3));
          await assert.rejects(second.$executeRaw`
            UPDATE fixture_object_staging SET size_bytes = size_bytes + 1 WHERE version_id = ${complete}::uuid
          `, /FIXTURE_OBJECT_HISTORY_IMMUTABLE/);
          // Explicit trusted publication is separate from registration.
          await first.$executeRaw`
            INSERT INTO fixture_object_heads (operation_id, version_id) VALUES (${binding.operation_id}, ${complete}::uuid)
          `;
          assert.equal(await inspect(complete), "PUBLISHED_VERIFIED");
          const token = await issueCapability(first, principal, identity, hooksFor, input, "RECOVER");
          const granted = await consumeCapability(second, principal, identity, hooksFor, input, "RECOVER", token);
          const observed = await observeVersion(second, principal, input, granted);
          const committed = await finishVersion(second, observed, granted);
          assert.equal(committed.replay, false);
          assert.equal(await inspect(complete), "COMMITTED_VERIFIED");
          // Only deliberate fault injection removes synthetic bytes. The
          // inspector/recovery must never repair or delete committed history.
          await fs.promises.unlink(versionPath(complete));
          assert.equal(await inspect(complete), "COMMITTED_BYTES_MISSING");
          await assert.rejects(recover(second, complete), /FIXTURE_STAGE_RECOVERY_DENIED/);
          const [history] = await second.$queryRaw`
            SELECT version_id FROM fixture_object_commitments WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(history.version_id, complete);
          const [final] = await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
          `;
          assert.equal(final.committed_at.getTime(), committed.committedAt.getTime());
          assert.deepEqual(await financialSnapshot(stagedPayment), before);
          await verifyCommission(stagedLead, 0);
          return { absent, partial, complete, unknown };
        }

        // Read-only inventory: two bounded sources, no all-directory readdir,
        // OFFSET, unbounded union sort, mutation or implicit adoption.
        const inventoryUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        function inventoryLimit(limit) {
          if (!Number.isInteger(limit) || limit < 1 || limit > 25)
            throw new Error("FIXTURE_INVENTORY_LIMIT_INVALID");
        }
        async function inventoryDatabasePage(client, cursor = null, limit = 25) {
          inventoryLimit(limit);
          if (cursor !== null && (typeof cursor !== "string" || !inventoryUuid.test(cursor)))
            throw new Error("FIXTURE_INVENTORY_CURSOR_INVALID");
          // Separate indexed keyset queries. Merging at most 2*(limit+1)
          // IDs avoids materializing a union over the entire inventory.
          const staging = cursor === null
            ? await client.$queryRaw`SELECT version_id FROM fixture_object_staging ORDER BY version_id LIMIT ${limit + 1}::int`
            : await client.$queryRaw`SELECT version_id FROM fixture_object_staging WHERE version_id > ${cursor}::uuid ORDER BY version_id LIMIT ${limit + 1}::int`;
          const registered = cursor === null
            ? await client.$queryRaw`SELECT version_id FROM fixture_object_versions ORDER BY version_id LIMIT ${limit + 1}::int`
            : await client.$queryRaw`SELECT version_id FROM fixture_object_versions WHERE version_id > ${cursor}::uuid ORDER BY version_id LIMIT ${limit + 1}::int`;
          const ids = [...new Set([...staging, ...registered].map(row => row.version_id))].sort();
          const items = [];
          for (const id of ids.slice(0, limit)) items.push(await inventoryObservation(client, id));
          return { items, nextCursor: ids.length > limit ? items[items.length - 1].versionId : null };
        }
        async function inventoryObservation(client, id) {
          // Never open a directory, symlink or other special entry. The
          // fixture directory is trusted; this lstat is not an atomic fence
          // against a privileged concurrent filesystem mutation.
          let kind;
          try {
            const entry = await fs.promises.lstat(versionPath(id));
            if (!entry.isFile()) kind = "UNSUPPORTED_ENTRY";
          } catch (error) {
            if (error.code !== "ENOENT") kind = "UNKNOWN_IO";
          }
          if (!kind) kind = await inspectStage(client, id);
          let activity = "NOT_ASSESSED";
          if (["AWAITING_BYTES", "INCOMPLETE_OR_MISMATCH", "VERIFIED_UNREGISTERED"].includes(kind)) {
            const row = await stageSnapshot(client, id);
            if (row) {
              const [clock] = await client.$queryRaw`
                SELECT (${row.created_at}::timestamptz <= clock_timestamp() - interval '1 hour') AS aged
              `;
              activity = clock.aged ? "AGED_PENDING_UNRESOLVED" : "RECENT_PENDING_UNRESOLVED";
              const [lease] = await client.$queryRaw`
                SELECT (expires_at > clock_timestamp()) AS current
                FROM fixture_stage_leases WHERE version_id = ${id}::uuid
              `;
              if (lease) activity = lease.current ? "LEASE_CURRENT_UNRESOLVED" : "LEASE_EXPIRED_UNRESOLVED";
            }
          }
          return { versionId: id, kind, activity };
        }
        // An open directory cursor is valid only for this scanner lifetime.
        // Each page reads at most limit physical entries, including invalid
        // names and already-known versions. No filesystem ordering promise.
        async function inventoryPhysicalPage(client, directory, limit = 25) {
          inventoryLimit(limit);
          const findings = [];
          let scanned = 0, exhausted = false;
          while (scanned < limit) {
            const entry = await directory.read();
            if (!entry) { exhausted = true; break; }
            scanned++;
            if (!inventoryUuid.test(entry.name) || !entry.isFile()) {
              // Do not echo an arbitrary filename or open a special entry.
              findings.push({ versionId: null, kind: "UNSUPPORTED_ENTRY", activity: "NOT_ASSESSED" });
              continue;
            }
            const [known] = await client.$queryRaw`
              SELECT (EXISTS (SELECT 1 FROM fixture_object_staging WHERE version_id = ${entry.name}::uuid)
                OR EXISTS (SELECT 1 FROM fixture_object_versions WHERE version_id = ${entry.name}::uuid)) AS present
            `;
            if (!known.present) findings.push(await inventoryObservation(client, entry.name));
          }
          return { scanned, findings, exhausted };
        }
        async function exerciseInventory(driverStages, advertiserStages) {
          // Aged intent is deliberately synthetic, inserted with its immutable
          // timestamp rather than modifying existing staging history.
          const aged = randomUUID();
          await first.$executeRaw`
            INSERT INTO fixture_object_staging
              (version_id, operation_id, actor_id, object_key, digest, size_bytes, created_at)
            SELECT ${aged}::uuid, operation_id, actor_id, object_key, digest, size_bytes,
              clock_timestamp() - interval '2 hours'
            FROM fixture_object_staging WHERE version_id = ${driverStages.absent}::uuid
          `;
          const unsupported = path.join(versionRoot, "fixture-invalid-name");
          await fs.promises.mkdir(unsupported);
          const symlink = randomUUID();
          await fs.promises.symlink(versionPath(driverStages.partial), versionPath(symlink));
          const snapshot = async () => ({
            staging: await second.$queryRaw`SELECT * FROM fixture_object_staging ORDER BY version_id`,
            versions: await second.$queryRaw`SELECT * FROM fixture_object_versions ORDER BY version_id`,
            heads: await second.$queryRaw`SELECT * FROM fixture_object_heads ORDER BY operation_id`,
            commitments: await second.$queryRaw`SELECT * FROM fixture_object_commitments ORDER BY operation_id`,
            leases: await second.$queryRaw`SELECT * FROM fixture_stage_leases ORDER BY version_id`,
            reservations: await second.$queryRaw`SELECT * FROM fixture_receipt_reservations ORDER BY operation_id`,
          });
          const before = await snapshot();
          await assert.rejects(inventoryDatabasePage(second, null, 0), /FIXTURE_INVENTORY_LIMIT_INVALID/);
          await assert.rejects(inventoryDatabasePage(second, null, 26), /FIXTURE_INVENTORY_LIMIT_INVALID/);
          await assert.rejects(inventoryDatabasePage(second, "not-a-uuid", 2), /FIXTURE_INVENTORY_CURSOR_INVALID/);
          let cursor = null, pages = 0;
          const observed = [];
          do {
            const page = await inventoryDatabasePage(recoveredClient, cursor, 2);
            assert.ok(page.items.length <= 2);
            if (page.nextCursor) assert.ok(!cursor || page.nextCursor > cursor);
            observed.push(...page.items);
            cursor = page.nextCursor;
            assert.ok(++pages < 100, "fixture cursor must terminate");
          } while (cursor);
          const expectedIds = [...new Set([...before.staging, ...before.versions].map(row => row.version_id))].sort();
          assert.deepEqual(observed.map(row => row.versionId), expectedIds);
          assert.ok(pages > 1);
          for (const fixture of [driverStages, advertiserStages]) {
            const find = id => observed.find(row => row.versionId === id);
            assert.equal(find(fixture.absent).kind, "AWAITING_BYTES");
            assert.equal(find(fixture.partial).kind, "INCOMPLETE_OR_MISMATCH");
            assert.equal(find(fixture.complete).kind, "COMMITTED_BYTES_MISSING");
            assert.equal(find(fixture.absent).activity, "RECENT_PENDING_UNRESOLVED");
          }
          assert.deepEqual(observed.find(row => row.versionId === aged), {
            versionId: aged, kind: "AWAITING_BYTES", activity: "AGED_PENDING_UNRESOLVED",
          });
          assert.ok(observed.some(row => row.kind === "LEGACY_VERSION_UNCLASSIFIED"));
          const directory = await fs.promises.opendir(versionRoot, { bufferSize: 2 });
          const physical = [];
          let scanned = 0, physicalPages = 0;
          try {
            await assert.rejects(inventoryPhysicalPage(second, directory, 26), /FIXTURE_INVENTORY_LIMIT_INVALID/);
            let page;
            do {
              page = await inventoryPhysicalPage(recoveredClient, directory, 2);
              assert.ok(page.scanned <= 2);
              scanned += page.scanned;
              physical.push(...page.findings);
              assert.ok(++physicalPages < 100, "fixture directory cursor must terminate");
            } while (!page.exhausted);
          } finally { await directory.close(); }
          assert.ok(physicalPages > 1 && scanned > physical.length);
          assert.deepEqual(physical.filter(row => row.kind === "UNATTRIBUTED_BYTES").map(row => row.versionId).sort(),
            [driverStages.unknown, advertiserStages.unknown].sort());
          assert.equal(physical.filter(row => row.kind === "UNSUPPORTED_ENTRY").length, 2);
          assert.deepEqual(await snapshot(), before);
          for (const fixture of [driverStages, advertiserStages]) {
            assert.deepEqual(await fs.promises.readFile(versionPath(fixture.unknown)), bytes);
            assert.deepEqual(await fs.promises.readFile(versionPath(fixture.partial)), bytes.subarray(0, 3));
            await assert.rejects(fs.promises.lstat(versionPath(fixture.complete)), error => error.code === "ENOENT");
          }
          assert.ok((await fs.promises.lstat(versionPath(symlink))).isSymbolicLink());
        }

        // Disposable recovery-worker lease. A current lease is evidence of
        // an execution grant, not evidence that remote bytes are in flight.
        await sql(`CREATE TABLE fixture_stage_leases (
          version_id uuid PRIMARY KEY REFERENCES fixture_object_staging(version_id),
          worker_id uuid NOT NULL, auth_user_id uuid NOT NULL, session_id uuid NOT NULL,
          generation bigint NOT NULL CHECK (generation > 0),
          heartbeat_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
          CHECK (expires_at > heartbeat_at)
        )`);
        await sql(`CREATE FUNCTION fixture_stage_lease_guard() RETURNS trigger LANGUAGE plpgsql AS $stage_lease$
          BEGIN
            IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'FIXTURE_LEASE_HISTORY_IMMUTABLE'; END IF;
            IF TG_OP = 'INSERT' THEN
              IF NEW.generation <> 1 THEN RAISE EXCEPTION 'FIXTURE_LEASE_HISTORY_IMMUTABLE'; END IF;
              RETURN NEW;
            END IF;
            IF NEW.version_id IS DISTINCT FROM OLD.version_id OR NEW.heartbeat_at < OLD.heartbeat_at
              OR NEW.expires_at <= clock_timestamp()
              THEN RAISE EXCEPTION 'FIXTURE_LEASE_HISTORY_IMMUTABLE'; END IF;
            IF NEW.generation = OLD.generation THEN
              IF OLD.expires_at <= clock_timestamp() OR NEW.expires_at < OLD.expires_at OR
                ROW(NEW.worker_id, NEW.auth_user_id, NEW.session_id)
                IS DISTINCT FROM ROW(OLD.worker_id, OLD.auth_user_id, OLD.session_id)
                THEN RAISE EXCEPTION 'FIXTURE_LEASE_HISTORY_IMMUTABLE'; END IF;
            ELSIF NEW.generation <> OLD.generation + 1 OR OLD.expires_at > clock_timestamp()
              THEN RAISE EXCEPTION 'FIXTURE_LEASE_HISTORY_IMMUTABLE';
            END IF;
            RETURN NEW;
          END;
          $stage_lease$`);
        await sql(`CREATE TRIGGER fixture_stage_lease_guard BEFORE INSERT OR UPDATE OR DELETE ON fixture_stage_leases
          FOR EACH ROW EXECUTE FUNCTION fixture_stage_lease_guard()`);
        const leaseDenied = () => new Error("FIXTURE_STAGE_LEASE_DENIED");
        function leaseShape(workerId, ttl) {
          if (typeof workerId !== "string" || !inventoryUuid.test(workerId) ||
              !Number.isInteger(ttl) || ttl < 1 || ttl > 30) throw leaseDenied();
        }
        async function assertStageLease(client, id, grant, lock = false) {
          const rows = lock
            ? await client.$queryRaw`SELECT version_id FROM fixture_stage_leases WHERE version_id = ${id}::uuid FOR SHARE`
            : null;
          const [current] = await client.$queryRaw`
            SELECT *, (expires_at > clock_timestamp()) AS active
            FROM fixture_stage_leases WHERE version_id = ${id}::uuid
          `;
          if (!current && !grant) return; // earlier isolated unleased cases only
          if (!current || !grant || (lock && rows.length !== 1) || !current.active ||
              grant.version_id !== id || current.worker_id !== grant.worker_id ||
              current.auth_user_id !== grant.auth_user_id || current.session_id !== grant.session_id ||
              current.generation !== grant.generation) throw leaseDenied();
        }
        async function mutateStageLease(client, principal, identity, hooksFor, input, id, workerId,
          ttl, prior = null, raceHooks = {}) {
          leaseShape(workerId, ttl);
          if (prior && (prior.version_id !== id || prior.worker_id !== workerId ||
              prior.auth_user_id !== identity.authUserId || prior.session_id !== identity.sessionId)) throw leaseDenied();
          const hooks = hooksFor(identity);
          return client.$transaction(async tx => {
            await lockPrincipalAccess(tx, hooks);
            const binding = await loadRecoveryBinding(tx, input.actor_id, input, principal);
            if (raceHooks.beforeEvidence) await raceHooks.beforeEvidence(tx);
            // Same order as registration: session/identity/account -> staging
            // -> lease. No row locks are held across byte transfer.
            const [stage] = await tx.$queryRaw`
              SELECT version_id, operation_id, actor_id, object_key, digest, size_bytes
              FROM fixture_object_staging WHERE version_id = ${id}::uuid FOR UPDATE
            `;
            if (!stage || stage.operation_id !== binding.operation_id || stage.actor_id !== binding.actor_id ||
                stage.object_key !== binding.object_key || stage.digest !== binding.digest ||
                stage.size_bytes !== binding.size_bytes) throw leaseDenied();
            const [existing] = await tx.$queryRaw`
              SELECT * FROM fixture_stage_leases WHERE version_id = ${id}::uuid FOR UPDATE
            `;
            let changed;
            if (prior) {
              await assertStageLease(tx, id, prior, true);
              [changed] = await tx.$queryRaw`
                WITH tick AS (SELECT clock_timestamp() AS at)
                UPDATE fixture_stage_leases SET heartbeat_at = tick.at,
                  expires_at = GREATEST(expires_at, tick.at + ${ttl}::int * interval '1 second')
                FROM tick WHERE version_id = ${id}::uuid AND generation = ${prior.generation}::bigint
                  AND expires_at > tick.at RETURNING fixture_stage_leases.*
              `;
            } else if (existing) {
              [changed] = await tx.$queryRaw`
                WITH tick AS (SELECT clock_timestamp() AS at)
                UPDATE fixture_stage_leases SET worker_id = ${workerId}::uuid, auth_user_id = ${identity.authUserId}::uuid,
                  session_id = ${identity.sessionId}::uuid, generation = generation + 1, heartbeat_at = tick.at,
                  expires_at = tick.at + ${ttl}::int * interval '1 second'
                FROM tick WHERE version_id = ${id}::uuid AND expires_at <= tick.at RETURNING fixture_stage_leases.*
              `;
            } else {
              [changed] = await tx.$queryRaw`
                WITH tick AS (SELECT clock_timestamp() AS at)
                INSERT INTO fixture_stage_leases (version_id, worker_id, auth_user_id, session_id, generation, heartbeat_at, expires_at)
                SELECT ${id}::uuid, ${workerId}::uuid, ${identity.authUserId}::uuid, ${identity.sessionId}::uuid,
                  1, tick.at, tick.at + ${ttl}::int * interval '1 second' FROM tick RETURNING *
              `;
            }
            if (!changed) throw leaseDenied();
            if (raceHooks.afterEvidence) await raceHooks.afterEvidence(tx);
            await hooks.beforeResult(tx);
            await assertStageLease(tx, id, changed, true);
            return changed;
          }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
        }
        async function registerLeasedStage(client, principal, identity, hooksFor, input, grant, fail = false) {
          if (grant.auth_user_id !== identity.authUserId || grant.session_id !== identity.sessionId) throw leaseDenied();
          const token = await issueCapability(first, principal, identity, hooksFor, input, "RECOVER");
          const hooks = await consumeCapability(client, principal, identity, hooksFor, input, "RECOVER", token);
          return registerVerifiedStage(client, principal, input, grant.version_id, hooks, fail, grant);
        }
        async function exerciseStageLeases({ principal, type, enroll, hooksFor }) {
          const fixtureLead = await lead(type === "DRIVER_SUBSCRIPTION" ? "DRIVER" : "ADVERTISER");
          const fixturePayment = await payment(fixtureLead, type);
          await assignAttestedOwner(first, fixturePayment, principal, attestation);
          const input = { ...captureRequest(fixturePayment), actor_id: principalActor(principal) };
          const before = await financialSnapshot(fixturePayment);
          const identity = await enroll(), other = await enroll(), hooks = hooksFor(identity);
          const binding = (await captureAndReserve(first, input, hooks)).binding;
          const id = await allocateStage(first, principal, input, hooks), worker = randomUUID();
          const claim = (client, who, workerId, ttl = 3, prior = null, raceHooks = {}) =>
            mutateStageLease(client, principal, who, hooksFor, input, id, workerId, ttl, prior, raceHooks);
          const [winner, loser] = await raceOnRow(
            raceHooks => claim(first, identity, worker, 3, null, raceHooks),
            raceHooks => claim(second, other, randomUUID(), 3, null, raceHooks));
          assert.equal(winner.status, "fulfilled");
          assert.equal(loser.status, "rejected");
          assert.equal(loser.reason.message, "FIXTURE_STAGE_LEASE_DENIED");
          const old = winner.value;
          assert.equal(old.generation, 1n);
          const renewed = await claim(second, identity, worker, 3, old);
          assert.equal(renewed.generation, old.generation);
          assert.ok(renewed.expires_at >= old.expires_at);
          await assert.rejects(claim(second, other, worker, 3, old), /FIXTURE_STAGE_LEASE_DENIED/);
          assert.equal((await inventoryObservation(second, id)).activity, "LEASE_CURRENT_UNRESOLVED");
          // Controlled local write, not a lease-aware remote upload endpoint.
          await fs.promises.writeFile(versionPath(id), bytes, { flag: "wx" });
          await assert.rejects(registerVerifiedStage(second, principal, input, id, hooks), /FIXTURE_STAGE_LEASE_DENIED/);
          await second.$queryRaw`
            SELECT 1::int AS waited FROM pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM
              ((SELECT expires_at FROM fixture_stage_leases WHERE version_id = ${id}::uuid) - clock_timestamp()))) + 0.02)
          `;
          assert.equal((await inventoryObservation(second, id)).activity, "LEASE_EXPIRED_UNRESOLVED");
          await assert.rejects(claim(second, identity, worker, 3, renewed), /FIXTURE_STAGE_LEASE_DENIED/);
          await assert.rejects(registerLeasedStage(second, principal, identity, hooksFor, input, renewed), /FIXTURE_STAGE_LEASE_DENIED/);
          // Reacquiring with the exact same worker and session still changes
          // the fence. A stale execution can never inherit the new grant.
          const current = await claim(first, identity, worker, 30);
          assert.equal(current.generation, 2n);
          await assert.rejects(claim(second, identity, worker, 30, renewed), /FIXTURE_STAGE_LEASE_DENIED/);
          await assert.rejects(registerLeasedStage(second, principal, identity, hooksFor, input, renewed), /FIXTURE_STAGE_LEASE_DENIED/);
          await assert.rejects(registerLeasedStage(second, principal, other, hooksFor, input, current), /FIXTURE_STAGE_LEASE_DENIED/);
          await assert.rejects(registerLeasedStage(second, principal, identity, hooksFor, input, current, true), /FIXTURE_STAGE_ROLLBACK/);
          assert.equal((await stageSnapshot(second, id)).registered, false);
          const result = await registerLeasedStage(recoveredClient, principal, identity, hooksFor, input, current);
          assert.deepEqual(result, { versionId: id, replay: false });
          assert.deepEqual(await registerLeasedStage(second, principal, identity, hooksFor, input, current),
            { versionId: id, replay: true });
          await assert.rejects(second.$executeRaw`
            UPDATE fixture_stage_leases SET generation = 1 WHERE version_id = ${id}::uuid
          `, /FIXTURE_LEASE_HISTORY_IMMUTABLE/);
          await assert.rejects(second.$executeRaw`
            DELETE FROM fixture_stage_leases WHERE version_id = ${id}::uuid
          `, /FIXTURE_LEASE_HISTORY_IMMUTABLE/);
          assert.equal(await inspectStage(second, id), "REGISTERED_UNPUBLISHED");
          assert.deepEqual(await fs.promises.readFile(versionPath(id)), bytes);
          assert.equal((await second.$queryRaw`
            SELECT operation_id FROM fixture_object_heads WHERE operation_id = ${binding.operation_id}
          `).length, 0);
          assert.equal((await second.$queryRaw`
            SELECT committed_at FROM fixture_receipt_reservations WHERE operation_id = ${binding.operation_id}
          `)[0].committed_at, null);
          assert.deepEqual(await financialSnapshot(fixturePayment), before);
          await verifyCommission(fixtureLead, 0);
        }

        await exerciseStageLeases({
          principal: sessionPrincipal, type: "DRIVER_SUBSCRIPTION",
          enroll: () => enrollSession(first, authA), hooksFor: sessionHooks,
        });
        console.log("PASS fixture driver staging lease: concurrent claim, heartbeat, expiration and stale generation denial");
        const driverStages = await exerciseInterruptedStages({
          principal: sessionPrincipal, type: "DRIVER_SUBSCRIPTION",
          enroll: () => enrollSession(first, authA), hooksFor: sessionHooks,
        });
        console.log("PASS fixture driver staging reconciliation: interrupted bytes, unattributed objects, exact recovery and missing committed bytes");
        await exerciseObjectVersions({
          principal: sessionPrincipal, type: "DRIVER_SUBSCRIPTION",
          enroll: () => enrollSession(first, authA), hooksFor: sessionHooks,
        });
        console.log("PASS fixture driver object versions: same-byte substitution, ABA, lock races and immutable commitment");
        await exerciseCapabilities({
          principal: sessionPrincipal, type: "DRIVER_SUBSCRIPTION",
          enroll: () => enrollSession(first, authA),
          revoke: identity => revokeSession(second, identity, "fixture-capability-operator"),
          hooksFor: sessionHooks, errorPattern: /FIXTURE_SESSION_ACCESS_DENIED/,
        });
        console.log("PASS fixture driver receipt capability: exact binding, one-attempt consumption, expiry and revocation");
        await exerciseSessionFiles({
          principal: sessionPrincipal, type: "DRIVER_SUBSCRIPTION",
          enroll: () => enrollSession(first, authA),
          revoke: identity => revokeSession(second, identity, "fixture-file-session-operator"),
          hooksFor: sessionHooks, errorPattern: /FIXTURE_SESSION_ACCESS_DENIED/,
        });
        console.log("PASS fixture driver session file access: pre-I/O denial, mid-write/read revocation and authorized recovery");
        await revokeFixtureAccess(first, sessionPrincipal, "fixture-security-operator", "fixture-account-wide-revoke");
        assert.deepEqual(await verifySessionIdentity(otherSession), { kind: "denied", status: 403 });
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "83");
        assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "30");
        console.log("PASS fixture financial session authority: subject, expiry, independent sessions, revocation races and historical replay");

        // Compose the real onboarding receipt and resolver with the same
        // disposable payment reservation/finalization contract.
        {
          const { OnboardingService } = require("../src/modules/onboarding/onboarding.service.ts");
          const { resolveFinancialAdvertiserLink } = require("../src/modules/auth/financial-advertiser-link.ts");
          const { createReviewedLinkTable, installIdentityGenerations, createAdvertiserAuthority } = require("./financial-advertiser-authority-fixture.cjs");
          const { createHash } = require("node:crypto");
          await sql(fs.readFileSync(path.join(api,
            "prisma/migrations/20261107_secure_idempotency_keys/migration.sql"), "utf8"));
          const subject = randomUUID();
          let correlation, authCalls = 0, createdUser;
          const onboarding = new OnboardingService(first, { getClient: () => ({ auth: { admin: {
            async createUser(input) {
              authCalls++;
              correlation = input.app_metadata.tad_onboarding_reservation;
              createdUser = { id: subject, email: input.email, is_anonymous: false, app_metadata: input.app_metadata };
              return { data: { user: createdUser }, error: null };
            },
            async getUserById(id) {
              assert.equal(id, subject);
              return { data: { user: createdUser }, error: null };
            },
            async deleteUser() { throw new Error("Unexpected fixture compensation"); },
          } } }) });
          const onboarded = await onboarding.onboardAdvertiser({
            name: "Fixture composed owner", companyName: "Fixture composed advertiser",
            email: "financial-composition@example.invalid", phone: "8095550164",
            password: "fixture-not-a-real-password", budget: 1,
            expectedScreens: 3, campaignMonths: 2, includeProduction: true, targetCity: "Santiago",
          }, randomUUID());
          assert.equal(authCalls, 1);
          assert.match(correlation, /^[a-f0-9]{64}$/);
          const advertiserId = onboarded.advertiserId;
          const campaign = await first.campaign.findUniqueOrThrow({ where: { id: onboarded.campaignId } });
          const receipt = await first.idempotencyKey.findUniqueOrThrow({ where: { key: correlation } });
          const expected = { authUserId: subject, entityId: advertiserId, correlation };
          assert.deepEqual(JSON.parse(receipt.response), { state: "COMMITTED", authUserId: subject,
            advertiserId, campaignId: campaign.id });
          assert.equal(receipt.requestHash, createHash("sha256").update("public-advertiser-onboarding:single-use:v1").digest("hex"));
          const composedPrincipal = { role: "ADVERTISER", id: advertiserId };
          await enrollFixtureAccess(first, composedPrincipal);
          await createReviewedLinkTable(sql);
          await first.$executeRaw`
            INSERT INTO fixture_advertiser_links (auth_user_id, advertiser_id, correlation)
            VALUES (${subject}::uuid, ${advertiserId}::uuid, ${correlation})
          `;
          await installIdentityGenerations(sql);
          const { resolve, lockSources } = createAdvertiserAuthority(expected, campaign.id, resolveFinancialAdvertiserLink);
          await sql(`CREATE TABLE fixture_composed_advertiser_sessions (
            session_id uuid PRIMARY KEY, auth_user_id uuid NOT NULL,
            advertiser_id uuid NOT NULL REFERENCES advertisers(id),
            correlation text NOT NULL, campaign_id uuid NOT NULL,
            link_generation bigint NOT NULL, receipt_generation bigint NOT NULL, campaign_generation bigint NOT NULL,
            valid_until timestamptz NOT NULL, revoked_at timestamptz, revoked_by text,
            CHECK ((revoked_at IS NULL AND revoked_by IS NULL) OR
              (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND length(btrim(revoked_by)) > 0))
          )`);
          await sql(`CREATE FUNCTION fixture_composed_session_guard() RETURNS trigger LANGUAGE plpgsql AS $composed_session$
            BEGIN
              IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'FIXTURE_COMPOSED_SESSION_IMMUTABLE'; END IF;
              IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR
                ROW(OLD.session_id, OLD.auth_user_id, OLD.advertiser_id, OLD.correlation, OLD.campaign_id,
                  OLD.link_generation, OLD.receipt_generation, OLD.campaign_generation, OLD.valid_until)
                IS DISTINCT FROM ROW(NEW.session_id, NEW.auth_user_id, NEW.advertiser_id, NEW.correlation, NEW.campaign_id,
                  NEW.link_generation, NEW.receipt_generation, NEW.campaign_generation, NEW.valid_until)
              THEN RAISE EXCEPTION 'FIXTURE_COMPOSED_SESSION_IMMUTABLE'; END IF;
              RETURN NEW;
            END;
            $composed_session$`);
          await sql(`CREATE TRIGGER fixture_composed_session_guard BEFORE UPDATE OR DELETE ON fixture_composed_advertiser_sessions
            FOR EACH ROW EXECUTE FUNCTION fixture_composed_session_guard()`);
          const transaction = (client, body) => client.$transaction(body, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          async function enrollAdvertiser(client, expiry = new Date(Date.now() + 600000)) {
            return transaction(client, async tx => {
              const g = await lockSources(tx), id = randomUUID();
              await tx.$executeRaw`
                INSERT INTO fixture_composed_advertiser_sessions
                  (session_id, auth_user_id, advertiser_id, correlation, campaign_id, link_generation,
                   receipt_generation, campaign_generation, valid_until)
                VALUES (${id}::uuid, ${subject}::uuid, ${advertiserId}::uuid, ${correlation},
                  ${campaign.id}::uuid, ${g.link}::bigint, ${g.receipt}::bigint, ${g.campaign}::bigint, ${expiry}::timestamptz)
              `;
              return { authUserId: subject, sessionId: id };
            });
          }
          async function checkAdvertiserSession(tx, identity) {
            const [session] = await tx.$queryRaw`
              SELECT * FROM fixture_composed_advertiser_sessions
              WHERE session_id = ${identity.sessionId}::uuid AND auth_user_id = ${identity.authUserId}::uuid
                AND advertiser_id = ${advertiserId}::uuid AND correlation = ${correlation}
                AND campaign_id = ${campaign.id}::uuid FOR SHARE
            `;
            if (!session || session.revoked_at) throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
            const g = await lockSources(tx);
            const [clock] = await tx.$queryRaw`SELECT (${session.valid_until}::timestamptz > clock_timestamp()) AS active`;
            if (!clock.active || session.link_generation !== g.link || session.receipt_generation !== g.receipt ||
                session.campaign_generation !== g.campaign)
              throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
            return { authUserId: identity.authUserId, sessionId: identity.sessionId, active: true };
          }
          function advertiserHooks(identity, hooks = {}) {
            return { principal: composedPrincipal, async beforeAccess(tx) {
              if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
              await checkAdvertiserSession(tx, identity);
              if (hooks.afterEvidence) await hooks.afterEvidence(tx);
            }, async beforeResult(tx) { await checkAdvertiserSession(tx, identity); } };
          }
          async function revokeAdvertiser(client, identity, hooks = {}) {
            return transaction(client, async tx => {
              if (hooks.beforeEvidence) await hooks.beforeEvidence(tx);
              const [row] = await tx.$queryRaw`
                SELECT revoked_at, revoked_by FROM fixture_composed_advertiser_sessions
                WHERE session_id = ${identity.sessionId}::uuid AND auth_user_id = ${identity.authUserId}::uuid FOR UPDATE
              `;
              if (!row) throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
              if (row.revoked_at) {
                assert.equal(row.revoked_by, "fixture-session-operator");
                return { ...row, replay: true };
              }
              const [changed] = await tx.$queryRaw`
                UPDATE fixture_composed_advertiser_sessions SET revoked_at = clock_timestamp(), revoked_by = 'fixture-session-operator'
                WHERE session_id = ${identity.sessionId}::uuid RETURNING revoked_at, revoked_by
              `;
              if (hooks.afterEvidence) await hooks.afterEvidence(tx);
              return { ...changed, replay: false };
            });
          }
          const capture = (client, identity, input, hooks = {}) => captureAndReserve(client, input, advertiserHooks(identity, hooks));
          const finish = (client, identity, binding, hooks = {}) => finalize(client, binding, false, advertiserHooks(identity, hooks));
          async function verifyAdvertiser(identity, client = second) {
            const adapter = new FinancialOwnerIdentityAdapter({
              decode: () => ({ sub: subject, session_id: identity.sessionId, role: "authenticated",
                aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 }),
              getFreshUser: async () => ({ kind: "verified", user: { id: subject, is_anonymous: false,
                app_metadata: { role: "ADVERTISER", entityId: advertiserId, tad_onboarding_reservation: correlation } } }),
              resolveAuthority: async (candidate, freshCorrelation) => {
                try {
                  return await transaction(client, async tx => {
                    const session = await checkAdvertiserSession(tx, candidate);
                    await assertActivePrincipal(tx, composedPrincipal, true);
                    const link = await resolve(tx, { authUserId: candidate.authUserId,
                      entityId: candidate.entityId, correlation: freshCorrelation });
                    if (link.kind !== "advertiser-committed-link") return link;
                    return { kind: "verified", session, link, accessActive: true };
                  });
                } catch (error) {
                  if (["FIXTURE_ADVERTISER_AUTHORITY_DENIED", "FIXTURE_OWNER_ACCESS_DENIED"].includes(error.message)) return { kind: "denied" };
                  throw error;
                }
              },
            });
            return adapter.verify({ ...request, user: { id: subject, role: "ADVERTISER", entityId: advertiserId } }, false);
          }
          let current = await enrollAdvertiser(first);
          const expired = await enrollAdvertiser(first, new Date(Date.now() - 60000));
          for (const kind of ["capture", "finalize"]) {
            for (const revokeFirst of [true, false]) {
              const active = await enrollAdvertiser(first), fixtureLead = await lead();
              const fixturePayment = await payment(fixtureLead);
              await assignAttestedOwner(first, fixturePayment, composedPrincipal, attestation);
              const input = { ...captureRequest(fixturePayment), actor_id: principalActor(composedPrincipal) };
              const before = await financialSnapshot(fixturePayment);
              assert.equal((await verifyAdvertiser(active)).kind, "identity-verified");
              await assert.rejects(capture(second, expired, input), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
              await assert.rejects(capture(second, { ...active, authUserId: authB }, input), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
              let binding;
              if (kind === "finalize") binding = (await capture(first, active, input)).binding;
              const operation = hooks => kind === "capture" ? capture(second, active, input, hooks) : finish(second, active, binding, hooks);
              const revoke = hooks => revokeAdvertiser(first, active, hooks);
              const [h, w] = await (revokeFirst ? raceOnRow(revoke, operation) : raceOnRow(operation, revoke));
              const [revoked, result] = revokeFirst ? [h, w] : [w, h];
              assert.equal(revoked.status, "fulfilled");
              assert.equal(revoked.value.replay, false);
              const rows = await recoveredClient.$queryRaw`
                SELECT * FROM fixture_receipt_reservations WHERE operation_id = ${input.operation_id}
              `;
              if (revokeFirst) {
                assert.equal(result.status, "rejected");
                assert.equal(result.reason.message, "FIXTURE_ADVERTISER_AUTHORITY_DENIED");
                assert.equal(rows.length, kind === "capture" ? 0 : 1);
                if (binding) assert.equal(rows[0].committed_at, null);
              } else {
                assert.equal(result.status, "fulfilled");
                assert.equal(result.value.replay, false);
                assert.equal(rows.length, 1);
                if (binding) assert.equal(rows[0].committed_at.getTime(), result.value.committedAt.getTime());
                const replay = kind === "capture" ? await capture(recoveredClient, current, input) : await finish(recoveredClient, current, binding);
                assert.equal(replay.replay, true);
              }
              await assert.rejects(capture(recoveredClient, active, input), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
              if (binding) await assert.rejects(finish(recoveredClient, active, binding), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
              assert.deepEqual(await verifyAdvertiser(active, recoveredClient), { kind: "denied", status: 403 });
              assert.equal((await verifyAdvertiser(current)).kind, "identity-verified");
              assert.deepEqual(await revokeAdvertiser(second, active), { ...revoked.value, replay: true });
              assert.deepEqual(await financialSnapshot(fixturePayment), before);
              await verifyCommission(fixtureLead, 0);
            }
          }
          // A historical commit remains immutable even after an ABA of any
          // authority source; the prior session may not replay the result.
          const abaLead = await lead(), abaPayment = await payment(abaLead);
          await assignAttestedOwner(first, abaPayment, composedPrincipal, attestation);
          const abaInput = { ...captureRequest(abaPayment), actor_id: principalActor(composedPrincipal) };
          const abaBefore = await financialSnapshot(abaPayment);
          const abaBinding = (await capture(first, current, abaInput)).binding;
          const committed = await finish(first, current, abaBinding);
          for (const source of ["link", "receipt", "campaign"]) {
            const stale = current;
            const writer = hooks => transaction(first, async tx => {
              if (source === "link") {
                await tx.$executeRaw`UPDATE fixture_advertiser_links SET auth_user_id = ${authB}::uuid WHERE advertiser_id = ${advertiserId}::uuid`;
                await tx.$executeRaw`UPDATE fixture_advertiser_links SET auth_user_id = ${subject}::uuid WHERE advertiser_id = ${advertiserId}::uuid`;
              } else if (source === "receipt") {
                await tx.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: true } });
                await tx.idempotencyKey.update({ where: { key: correlation }, data: { isLocked: false } });
              } else {
                await tx.campaign.update({ where: { id: campaign.id }, data: { advertiserId: advertiser.id } });
                await tx.campaign.update({ where: { id: campaign.id }, data: { advertiserId } });
              }
              if (hooks.afterEvidence) await hooks.afterEvidence(tx);
            });
            const [h, w] = await raceOnRow(writer, hooks => finish(second, stale, abaBinding, hooks));
            assert.equal(h.status, "fulfilled");
            assert.equal(w.status, "rejected");
            assert.equal(w.reason.message, "FIXTURE_ADVERTISER_AUTHORITY_DENIED");
            assert.deepEqual(await verifyAdvertiser(stale), { kind: "denied", status: 403 });
            await assert.rejects(capture(second, stale, abaInput), /FIXTURE_ADVERTISER_AUTHORITY_DENIED/);
            current = await enrollAdvertiser(first);
            assert.deepEqual(await finish(recoveredClient, current, abaBinding), { replay: true, committedAt: committed.committedAt });
          }
          assert.deepEqual(await financialSnapshot(abaPayment), abaBefore);
          await verifyCommission(abaLead, 0);
          await exerciseSessionFiles({
            principal: composedPrincipal, type: "ADVERTISER_CAMPAIGN",
            enroll: () => enrollAdvertiser(first),
            revoke: identity => revokeAdvertiser(second, identity),
            hooksFor: advertiserHooks, errorPattern: /FIXTURE_ADVERTISER_AUTHORITY_DENIED/,
          });
          console.log("PASS fixture advertiser session file access: pre-I/O denial, mid-write/read revocation and authorized recovery");
          await exerciseCapabilities({
            principal: composedPrincipal, type: "ADVERTISER_CAMPAIGN",
            enroll: () => enrollAdvertiser(first),
            revoke: identity => revokeAdvertiser(second, identity),
            hooksFor: advertiserHooks, errorPattern: /FIXTURE_ADVERTISER_AUTHORITY_DENIED/,
          });
          console.log("PASS fixture advertiser receipt capability: exact binding, one-attempt consumption, expiry and revocation");
          await exerciseObjectVersions({
            principal: composedPrincipal, type: "ADVERTISER_CAMPAIGN",
            enroll: () => enrollAdvertiser(first), hooksFor: advertiserHooks,
          });
          console.log("PASS fixture advertiser object versions: same-byte substitution, ABA, lock races and immutable commitment");
          const advertiserStages = await exerciseInterruptedStages({
            principal: composedPrincipal, type: "ADVERTISER_CAMPAIGN",
            enroll: () => enrollAdvertiser(first), hooksFor: advertiserHooks,
          });
          console.log("PASS fixture advertiser staging reconciliation: interrupted bytes, unattributed objects, exact recovery and missing committed bytes");
          await exerciseStageLeases({
            principal: composedPrincipal, type: "ADVERTISER_CAMPAIGN",
            enroll: () => enrollAdvertiser(first), hooksFor: advertiserHooks,
          });
          console.log("PASS fixture advertiser staging lease: concurrent claim, heartbeat, expiration and stale generation denial");
          await exerciseInventory(driverStages, advertiserStages);
          console.log("PASS fixture receipt inventory: bounded database and physical pages, aged uncertainty, unknown objects and no mutation");

          // Durable checkpoints for the DATABASE inventory only. Inspection
          // remains outside transactions; only scan metadata is written.
          await sql(`CREATE TABLE fixture_inventory_runs (
            run_id uuid PRIMARY KEY, page_size integer NOT NULL CHECK (page_size BETWEEN 1 AND 25),
            cursor uuid, revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
            observed_count integer NOT NULL DEFAULT 0 CHECK (observed_count >= 0),
            done boolean NOT NULL DEFAULT false
          )`);
          await sql(`CREATE TABLE fixture_inventory_pages (
            run_id uuid NOT NULL REFERENCES fixture_inventory_runs(run_id),
            request_id uuid NOT NULL, expected_revision integer NOT NULL CHECK (expected_revision >= 0),
            start_cursor uuid, next_cursor uuid, item_count integer NOT NULL CHECK (item_count BETWEEN 0 AND 25),
            done boolean NOT NULL, PRIMARY KEY (run_id, request_id), UNIQUE (run_id, expected_revision)
          )`);
          await sql(`CREATE TABLE fixture_inventory_findings (
            run_id uuid NOT NULL, request_id uuid NOT NULL, version_id uuid NOT NULL,
            kind text NOT NULL, activity text NOT NULL,
            PRIMARY KEY (run_id, version_id),
            FOREIGN KEY (run_id, request_id) REFERENCES fixture_inventory_pages(run_id, request_id)
          )`);
          for (const table of ["fixture_inventory_pages", "fixture_inventory_findings"]) {
            await sql("CREATE TRIGGER fixture_inventory_history_guard BEFORE UPDATE OR DELETE ON " + table +
              " FOR EACH ROW EXECUTE FUNCTION fixture_object_history_immutable()");
          }
          const checkpointDenied = () => new Error("FIXTURE_INVENTORY_CHECKPOINT_CONFLICT");
          async function createInventoryRun(client, pageSize) {
            inventoryLimit(pageSize);
            const id = randomUUID();
            await client.$executeRaw`
              INSERT INTO fixture_inventory_runs (run_id, page_size) VALUES (${id}::uuid, ${pageSize}::int)
            `;
            return id;
          }
          async function scanState(client, id, lock = false) {
            const rows = lock
              ? await client.$queryRaw`SELECT * FROM fixture_inventory_runs WHERE run_id = ${id}::uuid FOR UPDATE`
              : await client.$queryRaw`SELECT * FROM fixture_inventory_runs WHERE run_id = ${id}::uuid`;
            if (rows.length !== 1) throw checkpointDenied();
            return rows[0];
          }
          async function pageReceipt(client, id, requestId, expectedRevision) {
            const [row] = await client.$queryRaw`
              SELECT expected_revision, next_cursor, item_count, done FROM fixture_inventory_pages
              WHERE run_id = ${id}::uuid AND request_id = ${requestId}::uuid
            `;
            if (!row) return null;
            if (row.expected_revision !== expectedRevision) throw checkpointDenied();
            return { replay: true, revision: row.expected_revision + 1, nextCursor: row.next_cursor,
              count: row.item_count, done: row.done };
          }
          async function advanceInventoryPage(client, id, requestId, expectedRevision, raceHooks = {}, fail = false) {
            if (typeof id !== "string" || !inventoryUuid.test(id) ||
                typeof requestId !== "string" || !inventoryUuid.test(requestId) ||
                !Number.isInteger(expectedRevision) || expectedRevision < 0) throw checkpointDenied();
            const replay = await pageReceipt(client, id, requestId, expectedRevision);
            if (replay) return replay;
            const state = await scanState(client, id);
            // The exact same request may have committed between the two
            // reads. Recheck its receipt rather than returning a false conflict.
            if (state.done || state.revision !== expectedRevision) {
              const prior = await pageReceipt(client, id, requestId, expectedRevision);
              if (prior) return prior;
              throw checkpointDenied();
            }
            const page = await inventoryDatabasePage(client, state.cursor, state.page_size);
            const done = page.nextCursor === null;
            const ids = page.items.map(item => item.versionId);
            if (ids.length > state.page_size || ids.some((v, i) => !inventoryUuid.test(v) ||
                (i === 0 ? state.cursor !== null && v <= state.cursor : v <= ids[i - 1])) ||
                (!done && (ids.length !== state.page_size || page.nextCursor !== ids[ids.length - 1])))
              throw checkpointDenied();
            // A stale observation can be discarded, but must never advance
            // a newer cursor. No row locks are held while reading files.
            return client.$transaction(async tx => {
              if (raceHooks.beforeEvidence) await raceHooks.beforeEvidence(tx);
              const current = await scanState(tx, id, true);
              const prior = await pageReceipt(tx, id, requestId, expectedRevision);
              if (prior) return prior;
              if (current.done || current.revision !== expectedRevision ||
                  current.cursor !== state.cursor || current.page_size !== state.page_size)
                throw checkpointDenied();
              await tx.$executeRaw`
                INSERT INTO fixture_inventory_pages
                  (run_id, request_id, expected_revision, start_cursor, next_cursor, item_count, done)
                VALUES (${id}::uuid, ${requestId}::uuid, ${expectedRevision}::int,
                  ${state.cursor}::uuid, ${page.nextCursor}::uuid, ${ids.length}::int, ${done})
              `;
              for (const item of page.items) {
                await tx.$executeRaw`
                  INSERT INTO fixture_inventory_findings (run_id, request_id, version_id, kind, activity)
                  VALUES (${id}::uuid, ${requestId}::uuid, ${item.versionId}::uuid, ${item.kind}, ${item.activity})
                `;
              }
              const changed = await tx.$executeRaw`
                UPDATE fixture_inventory_runs SET cursor = ${page.nextCursor}::uuid,
                  revision = revision + 1, observed_count = observed_count + ${ids.length}::int, done = ${done}
                WHERE run_id = ${id}::uuid AND revision = ${expectedRevision}::int AND NOT done
              `;
              if (changed !== 1) throw checkpointDenied();
              if (raceHooks.afterEvidence) await raceHooks.afterEvidence(tx);
              if (fail) throw new Error("FIXTURE_INVENTORY_CHECKPOINT_ROLLBACK");
              return { replay: false, revision: expectedRevision + 1, nextCursor: page.nextCursor,
                count: ids.length, done };
            }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
          }
          async function runInventoryBudget(client, id, maxPages) {
            if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 3)
              throw new Error("FIXTURE_INVENTORY_BUDGET_INVALID");
            let state = await scanState(client, id);
            let pages = 0, items = 0;
            while (!state.done && pages < maxPages) {
              const result = await advanceInventoryPage(client, id, randomUUID(), state.revision);
              pages++;
              items += result.count;
              state = await scanState(client, id);
            }
            return { pages, items, done: state.done, revision: state.revision };
          }
          const inventoryEvidenceSnapshot = async () => ({
            staging: await second.$queryRaw`SELECT * FROM fixture_object_staging ORDER BY version_id`,
            versions: await second.$queryRaw`SELECT * FROM fixture_object_versions ORDER BY version_id`,
            heads: await second.$queryRaw`SELECT * FROM fixture_object_heads ORDER BY operation_id`,
            commitments: await second.$queryRaw`SELECT * FROM fixture_object_commitments ORDER BY operation_id`,
            leases: await second.$queryRaw`SELECT * FROM fixture_stage_leases ORDER BY version_id`,
            reservations: await second.$queryRaw`SELECT * FROM fixture_receipt_reservations ORDER BY operation_id`,
          });
          const evidenceBefore = await inventoryEvidenceSnapshot();
          const scan = await createInventoryRun(first, 2);
          const firstRequest = randomUUID();
          await assert.rejects(advanceInventoryPage(first, scan, firstRequest, 0, {}, true),
            /FIXTURE_INVENTORY_CHECKPOINT_ROLLBACK/);
          assert.equal((await scanState(second, scan)).revision, 0);
          assert.equal(await pageReceipt(second, scan, firstRequest, 0), null);
          assert.equal((await second.$queryRaw`
            SELECT version_id FROM fixture_inventory_findings WHERE run_id = ${scan}::uuid
          `).length, 0);
          // Discard the first successful response; replay on another client
          // uses the durable receipt and does not append findings.
          const firstPage = await advanceInventoryPage(first, scan, firstRequest, 0);
          assert.deepEqual(await advanceInventoryPage(recoveredClient, scan, firstRequest, 0),
            { ...firstPage, replay: true });
          await assert.rejects(advanceInventoryPage(second, scan, firstRequest, 1), /FIXTURE_INVENTORY_CHECKPOINT_CONFLICT/);
          const sameRequest = randomUUID();
          const [sameWinner, sameReplay] = await raceOnRow(
            raceHooks => advanceInventoryPage(first, scan, sameRequest, 1, raceHooks),
            raceHooks => advanceInventoryPage(second, scan, sameRequest, 1, raceHooks));
          assert.equal(sameWinner.status, "fulfilled");
          assert.equal(sameReplay.status, "fulfilled");
          assert.deepEqual(sameReplay.value, { ...sameWinner.value, replay: true });
          const thirdRequest = randomUUID(), staleRequest = randomUUID();
          const [winner, loser] = await raceOnRow(
            raceHooks => advanceInventoryPage(first, scan, thirdRequest, 2, raceHooks),
            raceHooks => advanceInventoryPage(second, scan, staleRequest, 2, raceHooks));
          assert.equal(winner.status, "fulfilled");
          assert.equal(loser.status, "rejected");
          assert.equal(loser.reason.message, "FIXTURE_INVENTORY_CHECKPOINT_CONFLICT");
          assert.equal(await pageReceipt(second, scan, staleRequest, 2), null);
          assert.equal((await scanState(second, scan)).revision, 3);
          await assert.rejects(runInventoryBudget(second, scan, 0), /FIXTURE_INVENTORY_BUDGET_INVALID/);
          await assert.rejects(runInventoryBudget(second, scan, 4), /FIXTURE_INVENTORY_BUDGET_INVALID/);
          // A new Prisma client resumes the durable cursor with a bounded
          // budget. The physical directory cursor is intentionally excluded.
          const batch = await runInventoryBudget(recoveredClient, scan, 1);
          assert.equal(batch.pages, 1);
          assert.ok(batch.items <= 2 && !batch.done);
          let remaining = batch, invocations = 1;
          while (!remaining.done) {
            remaining = await runInventoryBudget(second, scan, 3);
            assert.ok(remaining.pages <= 3 && remaining.items <= 6);
            assert.ok(++invocations < 100);
          }
          const finalScan = await scanState(first, scan);
          const findings = await second.$queryRaw`
            SELECT version_id, kind, activity FROM fixture_inventory_findings WHERE run_id = ${scan}::uuid ORDER BY version_id
          `;
          const expectedIds = [...new Set([...evidenceBefore.staging, ...evidenceBefore.versions].map(row => row.version_id))].sort();
          assert.deepEqual(findings.map(row => row.version_id), expectedIds);
          assert.equal(finalScan.observed_count, expectedIds.length);
          assert.equal(finalScan.done, true);
          const receipts = await second.$queryRaw`
            SELECT expected_revision, start_cursor, next_cursor, item_count, done FROM fixture_inventory_pages
            WHERE run_id = ${scan}::uuid ORDER BY expected_revision
          `;
          assert.equal(receipts.length, finalScan.revision);
          assert.equal(receipts.reduce((sum, row) => sum + row.item_count, 0), expectedIds.length);
          assert.equal(receipts[0].start_cursor, null);
          for (let index = 1; index < receipts.length; index++) {
            assert.equal(receipts[index].expected_revision, index);
            assert.equal(receipts[index].start_cursor, receipts[index - 1].next_cursor);
            assert.equal(receipts[index - 1].done, false);
          }
          assert.equal(receipts[receipts.length - 1].done, true);
          for (const fixture of [driverStages, advertiserStages]) {
            assert.equal(findings.find(row => row.version_id === fixture.complete).kind, "COMMITTED_BYTES_MISSING");
          }
          await assert.rejects(advanceInventoryPage(second, scan, randomUUID(), finalScan.revision),
            /FIXTURE_INVENTORY_CHECKPOINT_CONFLICT/);
          assert.deepEqual(await runInventoryBudget(second, scan, 3), { pages: 0, items: 0, done: true, revision: finalScan.revision });
          assert.deepEqual(await advanceInventoryPage(second, scan, firstRequest, 0), { ...firstPage, replay: true });
          await assert.rejects(second.$executeRaw`
            DELETE FROM fixture_inventory_findings WHERE run_id = ${scan}::uuid
          `, /FIXTURE_OBJECT_HISTORY_IMMUTABLE/);
          assert.deepEqual(await inventoryEvidenceSnapshot(), evidenceBefore);
          console.log("PASS fixture durable inventory checkpoint: rollback, concurrent CAS, exact receipt replay, bounded resume and unchanged evidence");
          await revokeFixtureAccess(first, composedPrincipal, "fixture-security-operator", "fixture-composed-account-revoked");
          assert.deepEqual(await verifyAdvertiser(current), { kind: "denied", status: 403 });
          await assert.rejects(capture(second, current, abaInput), /FIXTURE_OWNER_ACCESS_DENIED/);
          await assert.rejects(finish(second, current, abaBinding), /FIXTURE_OWNER_ACCESS_DENIED/);
          assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations"), "94");
          assert.equal(await sql("SELECT count(*) FROM fixture_receipt_reservations WHERE committed_at IS NOT NULL"), "38");
          assert.equal(await sql("SELECT count(*) FROM fixture_object_commitments"), "6");
          assert.equal(await sql("SELECT count(*) FROM fixture_object_staging"), "9");
          assert.equal(await sql("SELECT count(*) FROM fixture_stage_leases"), "2");
          assert.deepEqual(JSON.parse((await first.idempotencyKey.findUniqueOrThrow({ where: { key: correlation } })).response), JSON.parse(receipt.response));
          console.log("PASS fixture advertiser financial composition: actual onboarding, session revocation races, source ABA and historical replay");
        }
      } finally {
        await fs.promises.rm(recoveryRoot, { recursive: true });
      }
    }

  } finally {
    stage("cleanup-disconnect-start");
    const disconnected = await Promise.allSettled(clients.map(client => client.$disconnect()));
    stage("cleanup-disconnect-settled");
    // PostgreSQL must shut down cleanly to unlink its own Unix socket and lock
    // file. SIGKILL (docker rm -f) can leave those entries in the bind mount,
    // whose permissions are managed by the postgres container user.
    try {
      stage("cleanup-container-stop-start");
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
    stage("cleanup-directory-start");
    fs.rmdirSync(socket);
    fs.rmdirSync(directory);
    for (const result of disconnected) {
      if (result.status === "rejected") throw result.reason;
    }
  }
  // Success includes cleanup, not just the database assertions.
  stage("cleanup-complete");
  console.log("TAD_PAYMENT_PRISMA_INTEGRATION_PASS");
}

if (process.platform !== "linux" || process.argv.length !== 3 || process.argv[2] !== "--isolated-docker") {
  console.error("Refused: use --isolated-docker on Linux with a fresh fixture");
  process.exitCode = 2;
} else {
  verify().catch(error => {
    console.error("TAD_PAYMENT_PRISMA_INTEGRATION_FAIL:", error.message);
    process.exitCode = 1;
  });
}
