const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeCls, medianFinite, runtimeIdentity, measurementPortal, resolveBuildDirectory,
  assertPortalLinks, assertBaselinePortal, workingTreeObservation, installLabObservers, compareLabReports, installInteractionObserver, summarizeCoverage, isDeferredLandingChunk } = require('./landing-v3-measure.cjs');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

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

test('working tree observation preserves status and paths without reading contents or changing files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tad-landing-status-'));
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-q');
    fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n');
    fs.writeFileSync(path.join(root, 'tracked.js'), 'original');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    assert.deepEqual(workingTreeObservation(root), { dirtyWorkingTree: false, workingTreeStatus: [] });
    fs.writeFileSync(path.join(root, 'tracked.js'), 'synthetic-content-not-in-report');
    fs.mkdirSync(path.join(root, 'nested'));
    fs.writeFileSync(path.join(root, 'nested', 'new.js'), 'fixture');
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'fixture');
    const result = workingTreeObservation(root);
    assert.equal(result.dirtyWorkingTree, true);
    assert.deepEqual(result.workingTreeStatus, [' M tracked.js', '?? nested/new.js']);
    assert.ok(!JSON.stringify(result).includes('synthetic-content-not-in-report'));
    assert.equal(fs.readFileSync(path.join(root, 'tracked.js'), 'utf8'), 'synthetic-content-not-in-report');
    if (process.platform !== 'win32') {
      fs.writeFileSync(path.join(root, 'line\nbreak.js'), 'fixture');
      const quoted = workingTreeObservation(root).workingTreeStatus;
      assert.ok(quoted.includes('?? "line\\nbreak.js"'));
      assert.equal(quoted.length, 3);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lab attribution keeps latest LCP and bounded local resource paths without query strings or text', () => {
  const callbacks = new Map();
  class Observer {
    static supportedEntryTypes = ['largest-contentful-paint', 'layout-shift'];
    constructor(callback) { this.callback = callback; }
    observe({ type, buffered }) { assert.equal(buffered, true); callbacks.set(type, this.callback); }
  }
  const sandbox = { window: {}, URL, location: new URL('http://127.0.0.1:3003/'), PerformanceObserver: Observer };
  vm.runInNewContext('(' + installLabObservers.toString() + ')()', sandbox);
  const lab = sandbox.window.__landingLab;
  const emit = (type, entries) => callbacks.get(type)({ getEntries: () => entries });
  emit('largest-contentful-paint', [
    { startTime: 1000, size: 100, element: { tagName: 'H1', textContent: 'private-fixture-text' }, url: '', loadTime: 0, renderTime: 1000 },
    { startTime: 2200, size: 200, element: { tagName: 'IMG' }, url: 'http://127.0.0.1:3003/cabin.webp?fixture=private-query', loadTime: 2000, renderTime: 2200 },
  ]);
  emit('layout-shift', [{ value: 0.01, startTime: 2300, hadRecentInput: false }]);
  assert.deepEqual(Array.from(lab.lcp), [1000, 2200]);
  assert.equal(lab.lcpCandidate.tag, 'IMG');
  assert.equal(lab.lcpCandidate.path, '/cabin.webp');
  assert.equal(lab.lcpCandidate.renderMs, 2200);
  assert.equal(lab.shifts.length, 1);
  const navigation = { responseStart: 150 };
  const imageTiming = { name: 'http://127.0.0.1:3003/cabin.webp?fixture=private-query',
    startTime: 200, responseEnd: 1800 };
  const timings = lab.lcpImageTiming(navigation, [imageTiming]);
  assert.deepEqual(JSON.parse(JSON.stringify(timings)), {
    navigationResponseStartMs: 150, resourceStartDelayMs: 50,
    resourceElapsedMs: 1600, postResourceRenderDelayMs: 400,
  });
  assert.equal(Object.values(timings).reduce((sum, value) => sum + value, 0), 2200);
  assert.equal(lab.lcpImageTiming(navigation, []), null);
  assert.equal(lab.lcpImageTiming(navigation, [imageTiming, imageTiming]), null);
  assert.equal(lab.lcpImageTiming(navigation, [{ ...imageTiming, name: imageTiming.name + '2' }]), null);
  assert.equal(lab.lcpImageTiming(navigation, [{ ...imageTiming, startTime: 100 }]), null);
  assert.equal(lab.lcpImageTiming(navigation, [{ ...imageTiming, responseEnd: 2300 }]), null);
  assert.equal(lab.lcpImageTiming({ responseStart: 0 }, [imageTiming]), null);
  assert.doesNotMatch(JSON.stringify(timings), /private-query|cabin\.webp/);
  const resources = Array.from({ length: 7 }, (_, i) => ({
    name: 'http://127.0.0.1:3003/a' + i + '.webp?fixture=private-query',
    initiatorType: 'img', transferSize: 100 + i, encodedBodySize: 80, startTime: i, responseEnd: i + 1,
  }));
  resources.push({ name: 'https://remote.invalid/hidden-path', initiatorType: 'img', transferSize: 999,
    encodedBodySize: 800, startTime: 0, responseEnd: 1 });
  const evidence = lab.resourceEvidence(resources);
  assert.equal(evidence.byInitiatorType[0].count, 8);
  assert.equal(evidence.byInitiatorType[0].transferredBytes, 1720);
  assert.equal(evidence.largestLocalResources.length, 5);
  assert.equal(evidence.largestLocalResources[0].path, '/a6.webp');
  assert.doesNotMatch(JSON.stringify({ candidate: lab.lcpCandidate, evidence }), /private-query|private-fixture-text|remote\.invalid|hidden-path/);
  emit('largest-contentful-paint', [{ startTime: 2400, size: 300, url: 'https://remote.invalid/hidden-path' }]);
  assert.equal(lab.lcpCandidate.path, null);
  assert.equal(lab.lcpCandidate.tag, null);
  assert.equal(lab.lcpImageTiming(navigation, [imageTiming]), null);
});

test('lab comparison reports observed medians and overlapping sample ranges without causal claims', () => {
  const report = values => ({
    portal: 'advertiser', environment: { node: 'v22', platform: 'linux', architecture: 'x64' },
    performance: { status: 'LOCAL LAB SAMPLES', browser: 'fixture-browser', cpuSlowdown: 4,
      allSamplesMatchMeasuredBuild: true, developmentHmrAllowed: false, freshContexts: true, reducedMotion: true,
      network: { latencyMs: 150, downloadBytesPerSecond: 204800, uploadBytesPerSecond: 76800 },
      samples: values.map(lcpMs => ({ lcpMs, fcpMs: 1000, cls: 0, runtimeMatchesBuild: true,
        allowedDevelopmentHmrConnections: 0, viewport: { width: 390, height: 844 }, hardwareConcurrency: 4 })),
    },
  });
  const baseline = report([2292, 2276, 2284]);
  const current = report([2288, 2240, 2220]);
  const result = compareLabReports(current, baseline);
  assert.equal(result.status, 'OBSERVED LAB DELTA');
  assert.deepEqual(result.metrics.lcpMs, {
    baseline: { median: 2284, min: 2276, max: 2292 },
    current: { median: 2240, min: 2220, max: 2288 },
    medianDelta: -44, rangesOverlap: true,
  });
  assert.equal(result.metrics.cls.medianDelta, 0);
  // Historical reports without resource measurements remain comparable.
  assert.equal(result.metrics.transferredBytes, null);
  assert.equal(result.metrics.encodedResourceBytes, null);
  assert.equal(result.metrics.resourceCount, null);
  assert.equal(result.metrics.scriptResourceCount, null);
  for (const sample of baseline.performance.samples) Object.assign(sample, {
    transferredBytes: 344027, encodedResourceBytes: 339227, resourceCount: 16, scriptResourceCount: 8,
  });
  for (const sample of current.performance.samples) Object.assign(sample, {
    transferredBytes: 259050, encodedResourceBytes: 254550, resourceCount: 15, scriptResourceCount: 8,
  });
  const transfer = compareLabReports(current, baseline);
  assert.equal(transfer.metrics.transferredBytes.medianDelta, -84977);
  assert.equal(transfer.metrics.transferredBytes.rangesOverlap, false);
  assert.equal(transfer.metrics.encodedResourceBytes.medianDelta, -84677);
  assert.equal(transfer.metrics.resourceCount.medianDelta, -1);
  assert.equal(transfer.metrics.scriptResourceCount.medianDelta, 0);
  for (const invalid of [null, -1, 1.5, Infinity, '259050']) {
    current.performance.samples[0].transferredBytes = invalid;
    const comparison = compareLabReports(current, baseline);
    assert.equal(comparison.status, 'OBSERVED LAB DELTA');
    assert.equal(comparison.metrics.transferredBytes, null);
    assert.equal(comparison.metrics.resourceCount.medianDelta, -1);
  }
  for (const sample of current.performance.samples) sample.transferredBytes = 0;
  assert.equal(compareLabReports(current, baseline).metrics.transferredBytes.current.median, 0);
  assert.match(result.limitation, /no causal/);
  const incompatible = [
    r => { r.portal = 'driver'; },
    r => { r.performance.cpuSlowdown = 1; },
    r => { r.performance.browser = 'different-browser'; },
    r => { r.environment.node = 'v20'; },
    r => { r.performance.network.latencyMs = 0; },
    r => { r.performance.samples.pop(); },
    r => { r.performance.samples[0].viewport.width = 1440; },
    r => { r.performance.samples[0].hardwareConcurrency = 8; },
    r => { r.performance.samples[0].runtimeMatchesBuild = false; },
    r => { r.performance.samples[0].lcpMs = null; },
    r => { r.performance.developmentHmrAllowed = true; },
  ];
  for (const mutate of incompatible) {
    const changed = report([2288, 2240, 2220]);
    mutate(changed);
    assert.equal(compareLabReports(changed, baseline).status, 'NOT COMPARABLE');
  }
  const missingFcp = report([2288, 2240, 2220]);
  missingFcp.performance.samples[0].fcpMs = null;
  assert.equal(compareLabReports(missingFcp, baseline).metrics.fcpMs, null);
});

test('interaction timing retains only bounded numeric diagnostics and distinguishes missing or ambiguous samples', () => {
  const setup = supported => {
    let callback;
    let pending = [];
    class Observer {
      static supportedEntryTypes = supported ? ['event'] : [];
      constructor(fn) { callback = fn; }
      observe(options) { assert.equal(options.type, 'event'); assert.equal(options.durationThreshold, 16); }
      takeRecords() { const records = pending; pending = []; return records; }
    }
    const sandbox = { window: {}, performance: { now: () => 100 }, PerformanceObserver: Observer };
    vm.runInNewContext('(' + installInteractionObserver.toString() + ')()', sandbox);
    return { lab: sandbox.window.__landingInteractionLab,
      emit(entries) { callback({ getEntries: () => entries }); },
      queue(entries) { pending = entries; } };
  };
  const entry = (id, startTime, duration, name = 'keydown') => ({
    interactionId: id, startTime, duration, name, target: { value: 'private-fixture' },
  });
  const lab = setup(true);
  const start = lab.lab.begin();
  assert.equal(start, 100);
  lab.emit([entry(4, 99, 200), entry(5, 101, 24), entry(0, 102, 300),
    entry(8, 103, 100, 'mousemove'), entry(9, 131, 200)]);
  lab.queue([entry(5, 110, 40, 'keyup')]);
  const result = lab.lab.finish(start, 130);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { status: 'OBSERVED', durationMs: 40, interactionCount: 1 });
  assert.doesNotMatch(JSON.stringify(result), /private-fixture|target|keydown/);
  lab.lab.begin();
  assert.equal(lab.lab.finish(100, 130).status, 'NOT OBSERVED');
  assert.equal(lab.lab.finish(100, 130).durationMs, null);
  lab.emit([entry(1, 101, 16), entry(2, 102, 24)]);
  assert.equal(lab.lab.finish(100, 130).status, 'AMBIGUOUS');
  assert.equal(lab.lab.finish(100, 130).durationMs, null);
  lab.lab.begin();
  lab.emit([entry(1, 101, NaN), entry(2, 102, -1)]);
  assert.equal(lab.lab.finish(100, 130).status, 'NOT OBSERVED');
  // Exactly 128 retained records are valid; 129 can hide another ID.
  lab.lab.begin();
  lab.emit(Array.from({ length: 128 }, () => entry(7, 101, 24)));
  assert.equal(lab.lab.finish(100, 130).status, 'OBSERVED');
  lab.lab.begin();
  lab.emit([entry(1, 101, 24), ...Array.from({ length: 128 }, () => entry(2, 102, 40))]);
  assert.deepEqual(JSON.parse(JSON.stringify(lab.lab.finish(100, 130))),
    { status: 'OVERFLOW', durationMs: null, interactionCount: null });
  lab.lab.begin();
  lab.emit([entry(3, 101, 24), ...Array.from({ length: 128 }, () => entry(4, 102, 40, 'mousemove'))]);
  assert.deepEqual(JSON.parse(JSON.stringify(lab.lab.finish(100, 130))),
    { status: 'OBSERVED', durationMs: 24, interactionCount: 1 });
  lab.lab.begin();
  lab.emit(Array.from({ length: 128 }, () => entry(5, 101, 24)));
  lab.queue([entry(6, 102, 32)]);
  assert.deepEqual(JSON.parse(JSON.stringify(lab.lab.finish(100, 130))),
    { status: 'OVERFLOW', durationMs: null, interactionCount: null });
  lab.lab.begin();
  assert.equal(lab.lab.finish(100, 130).status, 'NOT OBSERVED');
  lab.emit([entry(7, 101, 24)]);
  assert.deepEqual(JSON.parse(JSON.stringify(lab.lab.finish(100, 130))),
    { status: 'OBSERVED', durationMs: 24, interactionCount: 1 });
  const unsupported = setup(false);
  assert.equal(unsupported.lab.finish(100, 130).status, 'UNSUPPORTED');
  assert.equal(unsupported.lab.finish(100, 130).durationMs, null);
});

test('passenger cabin diagnostic records distance and exact local resource without leaking URLs', () => {
  class Observer {
    static supportedEntryTypes = [];
  }
  const sandbox = { window: {}, URL, location: new URL('http://127.0.0.1:3003/'), PerformanceObserver: Observer };
  vm.runInNewContext('(' + installLabObservers.toString() + ')()', sandbox);
  const lab = sandbox.window.__landingLab;
  const url = 'http://127.0.0.1:3003/_next/static/media/tad-driver-passenger-cabin-v1.abc123.webp';
  const image = { currentSrc: url, src: url, complete: true, naturalWidth: 1200,
    getAttribute: () => 'lazy', getBoundingClientRect: () => ({ top: 2000, height: 240 }) };
  const timing = { name: url, startTime: 1000, responseEnd: 1944,
    transferSize: 84998, encodedBodySize: 84698 };
  const result = lab.passengerCabinEvidence([timing], image, 844, 0);
  assert.equal(result.distanceBelowViewport, 1156);
  assert.equal(result.matchingResourceCount, 1);
  assert.equal(result.timing.transferredBytes, 84998);
  assert.equal(result.decoded, true);
  assert.doesNotMatch(JSON.stringify(result), /http|\.webp/);
  assert.equal(lab.passengerCabinEvidence([], image, 844, 0).timing, null);
  assert.equal(lab.passengerCabinEvidence([timing, timing], image, 844, 0).timing, null);
  assert.equal(lab.passengerCabinEvidence([], null, 844, 0), null);
  assert.equal(lab.passengerCabinEvidence([], { ...image, currentSrc: 'https://remote.invalid/cabin.webp' }, 844, 0), null);
  assert.equal(lab.passengerCabinEvidence([], { ...image, currentSrc: url.replace('tad-driver-passenger-cabin-v1', 'other') }, 844, 0), null);
});

test('CSS coverage merges overlapping ranges and never reports source or query strings', () => {
  const base = new URL('http://127.0.0.1:3003/');
  const entries = [
    { url: base.href + '_next/static/css/example.css?private-query=1', text: 'private-source-text',
      ranges: [{ start: 0, end: 5 }, { start: 3, end: 8 }, { start: 10, end: 12 },
        { start: -1, end: 4 }, { start: 12, end: 100 }, { start: 1.5, end: 4 }] },
    { url: 'https://remote.invalid/_next/static/css/remote.css', text: 'remote', ranges: [{ start: 0, end: 6 }] },
  ];
  const css = summarizeCoverage(entries, base, 'css');
  assert.deepEqual(css, { status: 'OBSERVED', entries: 1, unavailableEntries: 0,
    sourceCodeUnits: 19, coveredCodeUnits: 10,
    files: [{ path: '/_next/static/css/example.css', sourceCodeUnits: 19, coveredCodeUnits: 10 }] });
  assert.doesNotMatch(JSON.stringify(css), /private-query|private-source|remote/);
});

test('V8 JavaScript coverage honors nested zero-count blocks and nested executed functions', () => {
  const base = new URL('http://127.0.0.1:3003/');
  const range = (startOffset, endOffset, count) => ({ startOffset, endOffset, count });
  const entry = {
    url: base.href + '_next/static/chunks/example.js?private-query=1',
    source: 'private-source-text!',
    functions: [
      { functionName: 'private-function', ranges: [range(0, 20, 1), range(5, 15, 0)] },
      { functionName: 'nested', ranges: [range(8, 10, 1)] },
      { functionName: 'duplicate', ranges: [range(8, 10, 1)] },
    ],
  };
  const js = summarizeCoverage([entry], base, 'js');
  assert.deepEqual(js, { status: 'OBSERVED', entries: 1, unavailableEntries: 0,
    sourceCodeUnits: 20, coveredCodeUnits: 12,
    files: [{ path: '/_next/static/chunks/example.js', sourceCodeUnits: 20, coveredCodeUnits: 12 }] });
  assert.doesNotMatch(JSON.stringify(js), /private-query|private-source|private-function/);
  const absent = summarizeCoverage([], base, 'js');
  assert.equal(absent.status, 'UNAVAILABLE');
  assert.equal(absent.coveredCodeUnits, null);
  const oldShape = summarizeCoverage([{ url: entry.url, text: entry.source, ranges: [] }], base, 'js');
  assert.equal(oldShape.status, 'UNAVAILABLE');
  assert.equal(oldShape.unavailableEntries, 1);
  const zero = summarizeCoverage([{ ...entry, functions: [{ ranges: [range(0, 20, 0)] }] }], base, 'js');
  assert.equal(zero.coveredCodeUnits, 0);
  for (const invalid of [
    [range(0, 21, 1)], [range(0, 10, 1), range(5, 15, 0)],
    [range(0, 20, 1), range(0, 20, 0)], [range(0, 20, -1)], [],
  ]) {
    const other = { ...entry, url: base.href + '_next/static/chunks/other.js',
      functions: [{ ranges: invalid }] };
    const partial = summarizeCoverage([entry, other], base, 'js');
    assert.equal(partial.status, 'PARTIAL');
    assert.equal(partial.unavailableEntries, 1);
    assert.equal(partial.coveredCodeUnits, null);
    assert.equal(partial.files[0].coveredCodeUnits, 12);
  }
});

test('cold desktop activation diagnostic stays isolated from mobile medians and coverage', () => {
  const source = fs.readFileSync(path.join(__dirname, 'landing-v3-measure.cjs'), 'utf8');
  const start = source.indexOf('async function desktopActivationSamples(');
  const end = source.indexOf('\nfunction isDeferredLandingChunk(', start);
  assert.ok(start >= 0 && end > start, 'Cold desktop diagnostic boundaries must exist.');
  const diagnostic = source.slice(start, end);
  assert.match(diagnostic, /\['no-preference', 'reduce'\]/);
  assert.match(diagnostic, /width: 1440, height: 1000/);
  assert.match(diagnostic, /assert.equal\(sample.scrollTop, 0/);
  assert.match(diagnostic, /sample.cls = sample.layoutShifts === null \? null : computeCls/);
  assert.doesNotMatch(diagnostic, /page\.coverage|rejectCookies\(|page\.keyboard|\.click\(/);
  assert.match(source, /if \(!developmentAllowed && PORTAL === 'advertiser'\) \{\s*desktopActivation = await desktopActivationSamples/);
  assert.match(source, /const median = key => medianFinite\(samples.map\(sample => sample\[key\]\)\)/);
});

test('early navigation interception only targets same-origin deferred webpack chunks', () => {
  const base = new URL('http://127.0.0.1:3003/');
  const initial = new Set(['/_next/static/chunks/123.abc123.js']);
  for (const [url, expected] of [
    ['/_next/static/chunks/3969.ba72589e6dd65194.js', true],
    ['/_next/static/chunks/123.abc123.js', false],
    ['/_next/static/chunks/6568-3fa78ca01769e2eb.js', false],
    ['/_next/static/chunks/app/page-c62636a223abbce6.js', false],
    ['/_next/static/css/123.abc123.css', false],
    ['/api/123.abc123.js', false],
    ['https://remote.invalid/_next/static/chunks/3969.ba72589e6dd65194.js', false],
  ]) {
    assert.equal(isDeferredLandingChunk(new URL(url, base), base, initial), expected, url);
  }
});

test('early cinematic navigation is separate from mobile timing and releases delivery gates', () => {
  const source = fs.readFileSync(path.join(__dirname, 'landing-v3-measure.cjs'), 'utf8');
  const diagnostic = source.slice(source.indexOf('async function earlyCinematicNavigation('),
    source.indexOf('async function browserSamples('));
  assert.match(diagnostic, /await gate;\s*await route.fallback\(\)/);
  assert.match(diagnostic, /assert.equal\(before.ctaFocused, true\)/);
  assert.match(diagnostic, /focusPreserved: after.ctaFocused/);
  assert.match(diagnostic, /assert.equal\(after.deferred, true\)/);
  assert.match(diagnostic, /assert.equal\(after.ctaFocused, true,/);
  assert.match(diagnostic, /assert.equal\(after.ctaInViewport, true\)/);
  assert.match(diagnostic, /await cta.press\('Enter'\)/);
  assert.match(diagnostic, /finally \{\s*release\(\);\s*await context.close\(\)/);
  assert.match(source, /earlyNavigation = await earlyCinematicNavigation\(browser, base, bundle\)/);
});
