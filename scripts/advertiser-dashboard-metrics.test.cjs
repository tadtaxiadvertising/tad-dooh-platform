"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const root = path.resolve(__dirname, "..");
const appRequire = createRequire(path.join(root, "apps/advertiser/package.json"));
const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const ts = appRequire("typescript");
const filename = path.join(root, "apps/advertiser/components/bi/MetricsGrid.tsx");
const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  fileName: filename,
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
}).outputText;
const moduleFixture = { exports: {} };
const allowed = new Set(["react", "react/jsx-runtime", "lucide-react"]);
new Function("exports", "require", "module", compiled)(
  moduleFixture.exports,
  name => {
    assert.ok(allowed.has(name), "Unexpected import: " + name);
    return appRequire(name);
  },
  moduleFixture,
);
const { MetricsGrid } = moduleFixture.exports;

function render(data) {
  return renderToStaticMarkup(React.createElement(MetricsGrid, { data }));
}
function metric(html, label) {
  const start = html.indexOf('aria-label="' + label + '"');
  assert.notEqual(start, -1, "Missing metric: " + label);
  const end = html.indexOf("</section>", start);
  assert.notEqual(end, -1);
  const body = html.slice(start, end);
  const value = body.match(/<p class="mt-3 [^"]+"[^>]*>([^<]*)<\/p>/);
  assert.ok(value, "Missing metric value: " + label);
  return value[1];
}

test("old or missing API data never invents a CTR or zero", () => {
  for (const data of [undefined, {}, { totalImpressions: null, totalCompletions: -1 }]) {
    const html = render(data);
    assert.equal(metric(html, "Impresiones acumuladas"), "—");
    assert.equal(metric(html, "Finalizaciones históricas"), "—");
    assert.equal(metric(html, "Impresiones verificadas hoy"), "—");
    assert.equal(metric(html, "CTR"), "—");
    assert.ok(!html.includes("0.34%"));
  }
  const html = render({ totalImpressions: 0, totalCompletions: 0 });
  assert.equal(metric(html, "Impresiones acumuladas"), "0");
  assert.equal(metric(html, "Finalizaciones históricas"), "0");
  assert.equal(metric(html, "Dispositivos con evidencia verificada"), "—");
});

test("verified evidence and legacy aggregates remain separately labeled", () => {
  const html = render({
    totalImpressions: 99,
    totalCompletions: 8,
    playbackEvidence: {
      legacyMetricBasis: "raw_plus_historical",
      assetScope: "videos_and_media_assets",
      liveSince: "2026-11-15T04:00:00.000Z",
      liveRawImpressions: 7,
      liveVerifiedImpressions: 3,
      allTimeVerifiedNodes: 2,
    },
  });
  assert.equal(metric(html, "Impresiones acumuladas"), "99");
  assert.equal(metric(html, "Impresiones registradas hoy"), "7");
  assert.equal(metric(html, "Impresiones verificadas hoy"), "3");
  assert.equal(metric(html, "Dispositivos con evidencia verificada"), "2");
  assert.equal(metric(html, "CTR"), "—");
  assert.ok(html.includes("2026-11-15T04:00:00.000Z"));
});

test("unknown evidence scope is not presented as verified; real zero survives", () => {
  const evidence = {
    legacyMetricBasis: "raw_plus_historical",
    assetScope: "videos_and_media_assets",
    liveSince: "2026-11-15T04:00:00.000Z",
    liveRawImpressions: 0,
    liveVerifiedImpressions: 0,
    allTimeVerifiedNodes: 0,
  };
  assert.equal(metric(render({ playbackEvidence: evidence }), "Impresiones verificadas hoy"), "0");
  assert.equal(metric(render({ playbackEvidence: { ...evidence, assetScope: "unknown" } }), "Impresiones verificadas hoy"), "—");
  assert.equal(metric(render({ playbackEvidence: { ...evidence, liveVerifiedImpressions: Infinity } }), "Impresiones verificadas hoy"), "—");
  assert.equal(metric(render({ playbackEvidence: { ...evidence, liveSince: "invalid" } }), "Impresiones verificadas hoy"), "—");
});
