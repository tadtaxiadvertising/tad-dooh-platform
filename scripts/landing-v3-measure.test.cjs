const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeCls, medianFinite, runtimeIdentity, measurementPortal, resolveBuildDirectory,
  assertPortalLinks, assertBaselinePortal } = require('./landing-v3-measure.cjs');
const path = require('node:path');

const shift = (startTime, value, hadRecentInput = false) => ({ startTime, value, hadRecentInput });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('CLS ignores input-related shifts and selects the largest session window', () => {
  near(computeCls([shift(100, 0.02), shift(200, 0.8, true), shift(300, 0.03), shift(2000, 0.09)]), 0.09);
  assert.equal(computeCls([]), 0);
  assert.equal(computeCls([shift(10, 0.8, true)]), 0);
});

test('CLS starts at the first shift, not navigation start', () => {
  near(computeCls([500, 1300, 2100, 2900, 3700, 4500, 5300].map(t => shift(t, 0.02))), 0.14);
});

test('CLS resets at one-second gaps or the five-second window limit', () => {
  near(computeCls([shift(100, 0.04), shift(1100, 0.05)]), 0.05);
  near(computeCls([500, 1400, 2300, 3200, 4100, 5000, 5500].map(t => shift(t, 0.02))), 0.12);
});

test('CLS uses chronological order and does not mutate samples', () => {
  const entries = [shift(3000, 0.02), shift(100, 0.1), shift(500, 0.05)];
  near(computeCls(entries), 0.15);
  assert.deepEqual(entries.map(item => item.startTime), [3000, 100, 500]);
});

test('lab median handles even samples and missing measurements explicitly', () => {
  assert.equal(medianFinite([300, 100, 200]), 200);
  assert.equal(medianFinite([100, 300, null, NaN]), 200);
  assert.equal(medianFinite([null, undefined, Infinity]), null);
  assert.equal(medianFinite([0]), 0);
});

const { createHash } = require('node:crypto');
const html = Buffer.from('<html><script src="/_next/static/chunks/page.js"></script></html>');
const rootHtmlSha256 = createHash('sha256').update(html).digest('hex');
const routeExclusiveJs = [{ file: 'static/chunks/page.js' }, { file: 'static/chunks/preload.js' }];
const scriptPaths = ['/_next/static/chunks/page.js'];
const identity = overrides => runtimeIdentity({ rootHtmlSha256, responseBody: html, routeExclusiveJs, scriptPaths, ...overrides });

test('exact prerendered HTML identity accepts manifest chunks absent from script tags', () => {
  const result = identity();
  assert.equal(result.matches, true);
  assert.equal(result.method, 'prerendered-html-sha256');
  assert.deepEqual(result.missingManifestScripts, ['static/chunks/preload.js']);
  assert.equal(result.expectedHtmlSha256, result.observedHtmlSha256);
});

test('different HTML is rejected even if all manifest script tags match', () => {
  const result = identity({
    responseBody: Buffer.concat([html, Buffer.from('changed')]),
    scriptPaths: routeExclusiveJs.map(asset => '/_next/' + asset.file),
  });
  assert.equal(result.matches, false);
  assert.deepEqual(result.missingManifestScripts, []);
  assert.notEqual(result.expectedHtmlSha256, result.observedHtmlSha256);
});

test('non-static fallback requires a nonempty complete manifest match', () => {
  assert.equal(identity({ rootHtmlSha256: null }).matches, false);
  assert.equal(identity({ rootHtmlSha256: null, routeExclusiveJs: [] }).matches, false);
  const result = identity({ rootHtmlSha256: null, scriptPaths: routeExclusiveJs.map(asset => '/_next/' + asset.file) });
  assert.equal(result.matches, true);
  assert.equal(result.method, 'manifest-script-paths');
});

test('measurement portal defaults to advertiser and accepts only the two public portals', () => {
  assert.equal(measurementPortal(), 'advertiser');
  assert.equal(measurementPortal('driver'), 'driver');
  for (const value of ['', 'admin', '../driver']) assert.throws(() => measurementPortal(value));
});

test('portal selects its build and rejects the other canonical build or relative override', () => {
  const root = path.resolve('fixture-root');
  const driver = path.join(root, 'apps', 'driver', '.next');
  const advertiser = path.join(root, 'apps', 'advertiser', '.next');
  assert.equal(resolveBuildDirectory(root, 'driver'), driver);
  assert.equal(resolveBuildDirectory(root, 'advertiser'), advertiser);
  assert.equal(resolveBuildDirectory(root, 'driver', driver), driver);
  assert.throws(() => resolveBuildDirectory(root, 'driver', advertiser), /other portal/);
  assert.throws(() => resolveBuildDirectory(root, 'driver', 'relative'), /absolute/);
});

test('portal marker rejects a wrong or ambiguous local landing', () => {
  assert.doesNotThrow(() => assertPortalLinks('driver', ['/driver/login']));
  assert.doesNotThrow(() => assertPortalLinks('advertiser', ['/advertiser/login']));
  assert.throws(() => assertPortalLinks('driver', ['/advertiser/login']), /selected portal/);
  assert.throws(() => assertPortalLinks('driver', ['/driver/login', '/advertiser/login']), /selected portal/);
  assert.throws(() => assertPortalLinks('driver', []), /selected portal/);
});

test('baseline comparison refuses another portal or an unidentified legacy build', () => {
  assert.doesNotThrow(() => assertBaselinePortal('driver', { portal: 'driver' }));
  assert.doesNotThrow(() => assertBaselinePortal('advertiser', { bundle: { buildDirectory: '/fixture/apps/advertiser/.next' } }));
  assert.throws(() => assertBaselinePortal('driver', { portal: 'advertiser' }), /same portal/);
  assert.throws(() => assertBaselinePortal('driver', { bundle: { buildDirectory: '/fixture/apps/advertiser/.next' } }), /same portal/);
  assert.throws(() => assertBaselinePortal('advertiser', {}), /same portal/);
});
