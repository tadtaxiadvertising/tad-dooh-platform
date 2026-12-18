// Disposable server fixture only; not a production policy or API integration.
const { readFileSync } = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { createClient } = require("@supabase/supabase-js");
const { Client } = require("pg");

let stage = "validate isolated target";
function check(condition, label) {
  if (!condition) throw new Error(label);
}
function success(result) {
  check(!result.error && result.data != null, "SDK operation failed");
  return result.data;
}
function denied(result) {
  check(result.error != null && result.data == null, "SDK denial expected");
}
function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function localUrl(value, protocol, port) {
  const url = new URL(value);
  check(
    url.protocol === protocol &&
      ["127.0.0.1", "localhost"].includes(url.hostname) &&
      url.port === port &&
      !url.search &&
      !url.hash,
    "Non-fixture target",
  );
  return url;
}
async function get(url) {
  return fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
}
async function rejectedResponse(url) {
  const response = await get(url);
  check([400, 401, 403, 404].includes(response.status), "HTTP denial expected");
  await response.body?.cancel();
}

async function main() {
  check(
    process.env.GITHUB_ACTIONS === "true" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
      process.argv.length === 3,
    "Hosted disposable runner required",
  );
  const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const api = localUrl(config.API_URL, "http:", "54321");
  check(!api.username && !api.password && api.pathname === "/", "Invalid API origin");
  localUrl(config.DB_URL, "postgresql:", "54322");
  check(typeof config.ANON_KEY === "string" && config.ANON_KEY.length > 0, "Missing local anon key");
  check(typeof config.SERVICE_ROLE_KEY === "string" && config.SERVICE_ROLE_KEY.length > 0, "Missing local service key");
  const options = {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  };
  const service = createClient(api.origin, config.SERVICE_ROLE_KEY, options);
  const anonymous = createClient(api.origin, config.ANON_KEY, options);
  const bucket = "invoices";
  const db = new Client({ connectionString: config.DB_URL, connectionTimeoutMillis: 10000 });
  const bytes = Buffer.from("%PDF-1.4\nsynthetic invoice fixture\n%%EOF\n");
  const hash = digest(bytes);

  stage = "create private bucket";
  success(await service.storage.createBucket(bucket, { public: false }));
  const metadata = success(await service.storage.getBucket(bucket));
  check(metadata.id === bucket && metadata.public === false, "Bucket must be private");

  stage = "install synthetic read-only owner policy";
  await db.connect();
  try {
    const rls = await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass");
    check(rls.rows[0]?.relrowsecurity === true, "Storage RLS must be enabled");
    await db.query(`
      CREATE POLICY fixture_invoice_owner_read ON storage.objects
      FOR SELECT TO authenticated
      USING (bucket_id = 'invoices' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)
    `);
  } finally {
    await db.end();
  }

  async function identity() {
    const email = randomUUID() + "@example.test";
    const password = randomUUID() + "Aa1!";
    const created = success(await service.auth.admin.createUser({ email, password, email_confirm: true }));
    const client = createClient(api.origin, config.ANON_KEY, options);
    const session = success(await client.auth.signInWithPassword({ email, password }));
    check(session.user.id === created.user.id, "Unexpected authenticated identity");
    return { client, id: created.user.id };
  }
  stage = "create synthetic identities";
  const owner = await identity();
  const other = await identity();
  check(owner.id !== other.id, "Distinct identities required");
  const path = owner.id + "/" + randomUUID() + ".pdf";
  const files = service.storage.from(bucket);
  const ownerFiles = owner.client.storage.from(bucket);
  const otherFiles = other.client.storage.from(bucket);
  const anonFiles = anonymous.storage.from(bucket);

  stage = "upload original document";
  success(await files.upload(path, bytes, { contentType: "application/pdf", upsert: false }));

  stage = "deny public and anonymous reads";
  const publicUrl = new URL(files.getPublicUrl(path).data.publicUrl);
  check(publicUrl.origin === api.origin && publicUrl.pathname === "/storage/v1/object/public/" + bucket + "/" + path, "Unexpected public path");
  await rejectedResponse(publicUrl);
  denied(await anonFiles.download(path));
  denied(await anonFiles.createSignedUrl(path, 30));

  stage = "authorize owner and isolate other tenant";
  check(digest(Buffer.from(await success(await ownerFiles.download(path)).arrayBuffer())) === hash, "Owner bytes differ");
  denied(await otherFiles.download(path));
  denied(await otherFiles.createSignedUrl(path, 30));

  stage = "deny unauthorized overwrites and duplicate insert";
  const replacement = Buffer.from("replacement");
  denied(await otherFiles.upload(path, replacement, { upsert: true }));
  denied(await ownerFiles.upload(path, replacement, { upsert: true }));
  denied(await files.upload(path, replacement, { upsert: false }));
  check(digest(Buffer.from(await success(await files.download(path)).arrayBuffer())) === hash, "Original bytes changed");

  stage = "retry identical bytes without overwrite";
  denied(await files.upload(path, bytes, { contentType: "application/pdf", upsert: false }));
  check(digest(Buffer.from(await success(await files.download(path)).arrayBuffer())) === hash, "Retry changed original bytes");

  stage = "privileged signer and signed token object scope";
  const otherPath = other.id + "/" + randomUUID() + ".pdf";
  const otherBytes = Buffer.from("%PDF-1.4\nother synthetic invoice\n%%EOF\n");
  const otherHash = digest(otherBytes);
  success(await files.upload(otherPath, otherBytes, { contentType: "application/pdf", upsert: false }));
  check(hash !== otherHash, "Fixture documents must differ");
  check(digest(Buffer.from(await success(await otherFiles.download(otherPath)).arrayBuffer())) === otherHash, "Second document not readable by owner");
  denied(await ownerFiles.download(otherPath));
  denied(await ownerFiles.createSignedUrl(otherPath, 60));

  // The privileged SDK is the server-side signing boundary, not an authorization check.
  const privileged = new URL(success(await files.createSignedUrl(path, 60)).signedUrl);
  const second = new URL(success(await files.createSignedUrl(otherPath, 60)).signedUrl);
  const signPrefix = "/storage/v1/object/sign/" + bucket + "/";
  for (const [url, key, expectedHash] of [[privileged, path, hash], [second, otherPath, otherHash]]) {
    check(url.origin === api.origin && url.pathname === signPrefix + key &&
      url.searchParams.getAll("token").length === 1 &&
      Boolean(url.searchParams.get("token")), "Unexpected privileged signed URL");
    const response = await get(url);
    check(response.status === 200, "Privileged signed URL must download");
    check(digest(Buffer.from(await response.arrayBuffer())) === expectedHash, "Privileged signed bytes differ");
  }
  const wrongObject = new URL(privileged);
  wrongObject.pathname = signPrefix + otherPath;
  await rejectedResponse(wrongObject);
  const reverse = new URL(second);
  reverse.pathname = signPrefix + path;
  await rejectedResponse(reverse);
  console.log("PASS: privileged signed download, bidirectional token/object binding, duplicate retry preserves bytes");

  stage = "signed URL issuance and real download";
  const signed = new URL(success(await ownerFiles.createSignedUrl(path, 10)).signedUrl);
  check(
    signed.origin === api.origin &&
      signed.pathname === "/storage/v1/object/sign/" + bucket + "/" + path &&
      signed.searchParams.getAll("token").length === 1 &&
      Boolean(signed.searchParams.get("token")),
    "Unexpected signed URL",
  );
  const before = await get(signed);
  check(before.status === 200, "Valid signed URL must download");
  check(digest(Buffer.from(await before.arrayBuffer())) === hash, "Signed bytes differ");

  stage = "reject expired signed URL";
  await delay(12000);
  await rejectedResponse(signed);

  stage = "server remains accessible after expiry";
  check(digest(Buffer.from(await success(await ownerFiles.download(path)).arrayBuffer())) === hash, "Owner download after expiry failed");
  console.log("PASS: private bucket, public/anonymous denial, owner access, tenant isolation, overwrite/duplicate denial, signed download, expiry, SHA-256");
}

main().catch(() => {
  // Never emit SDK errors, request URLs, status files, JWTs or connection strings.
  console.error("FAIL: private Storage fixture stage: " + stage);
  process.exitCode = 1;
});
