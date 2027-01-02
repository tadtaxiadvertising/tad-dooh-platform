"use strict";

// Called only by the network-disabled disposable payroll fixture.
// No CLI, credentials, ambient DATABASE_URL or customer data.
const assert = require("node:assert/strict");
const table = '"public"."tad_payroll_reference_benchmark_lab"';
const index = '"public"."tad_payroll_reference_benchmark_idx"';
const sizes = [10000, 100000];

function reference(n) {
  return "PAY-2611-" + String(n).padStart(8, "0") + "-0000-4000-8000-000000000000";
}

function nodeTypes(plan) {
  return [plan["Node Type"], ...(plan.Plans || []).flatMap(nodeTypes)];
}

async function measurePayrollReferenceIndexes(sql) {
  assert.equal(await sql("SELECT current_database() || ':' || (inet_server_addr() IS NULL)::text"),
    "tad_finance_payroll_fixture:true");
  const metrics = [];
  // Clone physical column types and defaults but not the financial rows,
  // relations or indexes. This is a reference-index microbenchmark only.
  await sql('CREATE TABLE ' + table + ' (LIKE "public"."payroll_payments" INCLUDING DEFAULTS INCLUDING CONSTRAINTS)');
  for (const rows of sizes) {
    // Fixed data distribution: 80% non-null unique references, 20% pending.
    // Generate identical data for both construction modes.
    await sql("TRUNCATE " + table);
    await sql(`
      INSERT INTO ${table} ("id", "driver_id", "amount", "month", "year", "status", "reference_num")
      SELECT gen_random_uuid(), 'synthetic-' || n, 100, 11, 2026,
        CASE WHEN n % 5 = 0 THEN 'PENDING' ELSE 'PAID' END,
        CASE WHEN n % 5 = 0 THEN NULL ELSE
          'PAY-2611-' || lpad(n::text, 8, '0') || '-0000-4000-8000-000000000000' END
      FROM generate_series(1, ${rows}) AS n
    `);
    await sql("ANALYZE " + table);
    assert.equal(await sql("SELECT count(*) FROM " + table), String(rows));
    assert.equal(await sql("SELECT count(*) FROM " + table + ' WHERE "reference_num" IS NULL'), String(rows / 5));

    const sample = async () => {
      const samples = [];
      const nodes = new Set();
      // Fixed distinct hits, not a cache-flushing or load-generation test.
      for (const offset of [1, 2, 3, 4, 6]) {
        const ref = reference(rows / 2 + offset);
        const statement = 'SELECT count(*) FROM ' + table + ' WHERE "reference_num" = ' + "'" + ref + "'";
        assert.equal(await sql(statement), "1");
        const [result] = JSON.parse(await sql("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement));
        const elapsed = result["Execution Time"];
        assert.ok(Number.isFinite(elapsed) && elapsed >= 0);
        samples.push(elapsed);
        nodeTypes(result.Plan).forEach(node => nodes.add(node));
      }
      return { samples, nodes: [...nodes] };
    };

    const unindexed = await sample();
    const builds = [];
    let indexed;
    // Alternate construction order to reduce order bias. Never build both
    // indexes simultaneously. Timings include docker exec/psql overhead.
    const order = rows === sizes[0]
      ? ["ordinary", "concurrent", "concurrent", "ordinary"]
      : ["concurrent", "ordinary", "ordinary", "concurrent"];
    for (const mode of order) {
      const start = process.hrtime.bigint();
      await sql('CREATE UNIQUE INDEX ' + (mode === "concurrent" ? "CONCURRENTLY " : "") +
        '"tad_payroll_reference_benchmark_idx" ON ' + table + ' ("reference_num")');
      const wallMs = Number(process.hrtime.bigint() - start) / 1e6;
      const state = JSON.parse(await sql(`
        SELECT json_build_object('valid', i.indisvalid, 'ready', i.indisready,
          'live', i.indislive, 'unique', i.indisunique,
          'bytes', pg_relation_size(i.indexrelid))
        FROM pg_index i
        WHERE i.indexrelid = 'public.tad_payroll_reference_benchmark_idx'::regclass
          AND i.indrelid = 'public.tad_payroll_reference_benchmark_lab'::regclass
      `));
      assert.ok(state.valid && state.ready && state.live && state.unique);
      assert.ok(Number.isFinite(wallMs) && wallMs >= 0 && state.bytes > 0);
      builds.push({ mode, wallMs, bytes: state.bytes });
      if (!indexed) indexed = await sample();
      await sql("DROP INDEX " + index);
    }
    assert.equal(await sql("SELECT count(*) FROM " + table), String(rows));
    metrics.push({ rows, builds, lookups: { unindexed, indexed } });
  }
  await sql("DROP TABLE " + table);
  return metrics;
}

module.exports = { measurePayrollReferenceIndexes };
