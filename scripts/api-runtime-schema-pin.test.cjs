"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { schemaBlobId, assertRuntimeSchema } = require("./assert-api-runtime-schema.cjs");

const root = path.resolve(__dirname, "..");
const schema = fs.readFileSync(path.join(root, "apps/api/prisma/schema.prisma"));

test("blob identity matches Git encoding", () => {
  assert.equal(schemaBlobId(Buffer.from("hello\n")), "ce013625030ba8dba906f756967f9e9ca394464a");
});

test("reviewed runtime schema passes; adding a model fails", () => {
  assert.doesNotThrow(() => assertRuntimeSchema(schema));
  const expanded = Buffer.concat([schema, Buffer.from("\nmodel Unreviewed { id String @id }\n")]);
  assert.throws(() => assertRuntimeSchema(expanded), /API_RUNTIME_SCHEMA_DRIFT/);
});

test("even a change within an existing model or missing schema fails", () => {
  const altered = Buffer.from(schema);
  altered[0] ^= 1;
  assert.throws(() => assertRuntimeSchema(altered), /API_RUNTIME_SCHEMA_DRIFT/);
  assert.throws(() => assertRuntimeSchema(Buffer.alloc(0)), /API_RUNTIME_SCHEMA_DRIFT/);
  assert.throws(() => assertRuntimeSchema(undefined), TypeError);
});

test("required Prisma job runs pin guard before validation and generation", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const prisma = workflow.slice(workflow.indexOf("  prisma:\n"), workflow.indexOf("  security:\n"));
  const guard = prisma.indexOf("node scripts/assert-api-runtime-schema.cjs");
  assert.ok(guard >= 0);
  assert.ok(guard < prisma.indexOf("pnpm exec prisma validate"));
  assert.ok(guard < prisma.indexOf("pnpm exec prisma generate"));
  assert.match(prisma, /node --test scripts\/api-runtime-schema-pin\.test\.cjs/);
  assert.doesNotMatch(prisma, /continue-on-error:\s*true/);
});

test("direct API Docker builds verify the schema before dependency install", () => {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile.api"), "utf8");
  const first = dockerfile.indexOf("RUN node scripts/assert-api-runtime-schema.cjs");
  assert.ok(first >= 0);
  assert.ok(dockerfile.indexOf("COPY scripts/assert-api-runtime-schema.cjs ./scripts/") < first);
  assert.ok(dockerfile.indexOf("COPY apps/api/prisma/schema.prisma ./apps/api/prisma/schema.prisma") < first);
  assert.ok(dockerfile.includes("COPY scripts/assert-api-runtime-schema.cjs ./scripts/"));
  assert.ok(dockerfile.includes("COPY apps/api/prisma/schema.prisma ./apps/api/prisma/schema.prisma"));
  assert.ok(first < dockerfile.indexOf("RUN apk add"));
  assert.ok(first < dockerfile.indexOf("RUN pnpm install"));
  assert.ok(first < dockerfile.indexOf("RUN npx prisma generate"));
  assert.doesNotMatch(dockerfile, /RUN node scripts\/assert-api-runtime-schema\.cjs[^\n]*\|\|/);
});
