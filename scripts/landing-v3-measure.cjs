#!/usr/bin/env node
'use strict';

// Local lab samples and exact gzip sizes from an existing Next build.
// This script never builds, starts a server, installs tools, or calls a remote host.
// LANDING_MEASURE_BUNDLE_ONLY=true node scripts/landing-v3-measure.cjs
// LANDING_BASE_URL=http://127.0.0.1:3003 node scripts/landing-v3-measure.cjs
// LANDING_MEASURE_PORTAL=driver LANDING_BASE_URL=http://127.0.0.1:3004 node scripts/landing-v3-measure.cjs
// Optional report: LANDING_MEASURE_REPORT=absolute/outside/repo/report.json
// Optional comparison: LANDING_BASELINE_REPORT=.../earlier-report.json
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { localBaseUrl, loadChromium, outsideDirectory, gitSha, guardContext,
  evidenceCollector, recordErrors, assertNoSideEffects, rejectCookies } = require('./landing-v3-smoke.cjs');

const { DRIVER_HERO_WIDTHS, summarizeDriverHero } = require('./driver-hero-evidence.cjs');
const { createHeroProfiles, heroFixture, compareHeroPair } = require('./driver-hero-counterfactual.cjs');

const ROOT = path.resolve(__dirname, '..');
function measurementPortal(value = 'advertiser') {
  assert.ok(['advertiser', 'driver'].includes(value), 'LANDING_MEASURE_PORTAL must be advertiser or driver.');
  return value;
}

function resolveBuildDirectory(root, portal, suppliedBuild) {
  measurementPortal(portal);
  if (suppliedBuild) {
    assert.ok(path.isAbsolute(suppliedBuild), 'LANDING_BUILD_DIR must be absolute.');
    assert.ok(!/^(\\\\|\/\/)/.test(suppliedBuild), 'LANDING_BUILD_DIR must use a local disk, not a network share.');
  }
  const selected = suppliedBuild ? path.resolve(suppliedBuild) : path.join(root, 'apps', portal, '.next');
  const other = portal === 'driver' ? 'advertiser' : 'driver';
  assert.notEqual(selected, path.join(root, 'apps', other, '.next'), 'Build directory belongs to the other portal.');
  return selected;
}

function assertPortalLinks(portal, links) {
  measurementPortal(portal);
  const other = portal === 'driver' ? 'advertiser' : 'driver';
  assert.ok(links.includes('/' + portal + '/login') && !links.includes('/' + other + '/login'),
    'Running root does not match the selected portal.');
}

function assertBaselinePortal(portal, baseline) {
  // Legacy reports from the default advertiser build predate the portal field.
  const directory = baseline.bundle?.buildDirectory?.replaceAll('\\', '/');
  const recorded = baseline.portal ?? (directory?.endsWith('/apps/advertiser/.next') ? 'advertiser' : null);
  assert.equal(recorded, portal, 'Baseline must identify the same portal.');
}

const PORTAL = measurementPortal(process.env.LANDING_MEASURE_PORTAL);
const BUILD = resolveBuildDirectory(ROOT, PORTAL, process.env.LANDING_BUILD_DIR);

function readJson(filename) {
  assert.ok(fs.existsSync(filename), `Missing build artifact: ${path.relative(ROOT, filename)}`);
  return JSON.parse(fs.readFileSync(filename, 'utf8'));
}

function assetSize(asset) {
  assert.equal(typeof asset, 'string');
  const filename = path.resolve(BUILD, asset);
  const relative = path.relative(BUILD, filename);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative),
    'Build asset must remain inside the build directory.');
  const bytes = fs.readFileSync(filename);
  return { file: asset.replaceAll('\\', '/'), bytes: bytes.length,
    gzipBytes: zlib.gzipSync(bytes, { level: 9 }).length };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Static App Router pages have an exact prerendered HTML artifact. Manifest
// chunk membership is a size accounting model, not a contract for script tags.
function runtimeIdentity({ rootHtmlSha256, responseBody, routeExclusiveJs, scriptPaths }) {
  const missingManifestScripts = routeExclusiveJs
    .filter(asset => !scriptPaths.includes('/_next/' + asset.file))
    .map(asset => asset.file);
  const observedHtmlSha256 = sha256(responseBody);
  const method = rootHtmlSha256 ? 'prerendered-html-sha256' : 'manifest-script-paths';
  const matches = rootHtmlSha256
    ? observedHtmlSha256 === rootHtmlSha256
    : routeExclusiveJs.length > 0 && missingManifestScripts.length === 0;
  return { matches, method, expectedHtmlSha256: rootHtmlSha256 || null,
    observedHtmlSha256, missingManifestScripts };
}

function workingTreeObservation(root) {
  const status = execFileSync('git', ['-C', root, '-c', 'core.quotePath=true',
    'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8' })
    .split('\n').filter(Boolean);
  return { dirtyWorkingTree: status.length > 0, workingTreeStatus: status };
}

function bundleMeasurement() {
  const buildManifest = readJson(path.join(BUILD, 'build-manifest.json'));
  const appManifestPath = path.join(BUILD, 'app-build-manifest.json');
  const appManifest = fs.existsSync(appManifestPath) ? readJson(appManifestPath) : null;
  const appRoot = appManifest?.pages?.['/page'];
  const pagesRoot = buildManifest.pages?.['/'];
  assert.ok(appRoot || pagesRoot, 'No landing root entry exists in the current build manifests.');
  const router = appRoot ? 'App Router' : 'Pages Router';
  const prerender = appRoot ? readJson(path.join(BUILD, 'prerender-manifest.json')) : null;
  const staticRoot = prerender?.routes?.['/']?.initialRevalidateSeconds === false;
  const pagesHtml = path.join(BUILD, 'server', 'pages', 'index.html');
  const staticHtml = appRoot ? (staticRoot ? path.join(BUILD, 'server', 'app', 'index.html') : null)
    : (fs.existsSync(pagesHtml) ? pagesHtml : null);
  const rootHtmlSha256 = staticHtml ? sha256(fs.readFileSync(staticHtml)) : null;
  const shellFiles = appRoot ? appManifest.pages['/layout'] || [] : buildManifest.pages['/_app'] || [];
  const rootFiles = appRoot || pagesRoot;
  const allInitial = [...new Set([...shellFiles, ...rootFiles,
    ...(appRoot ? buildManifest.rootMainFiles || [] : [])])];
  const initialJs = allInitial.filter(file => file.endsWith('.js')).map(assetSize);
  const css = allInitial.filter(file => file.endsWith('.css')).map(assetSize);
  const shell = new Set(shellFiles.filter(file => file.endsWith('.js')));
  const routeExclusiveJs = initialJs.filter(asset => !shell.has(asset.file));
  const sourceRoot = execFileSync('git', ['-C', BUILD, 'rev-parse', '--show-toplevel'],
    { cwd: ROOT, encoding: 'utf8' }).trim();
  return {
    router,
    buildDirectory: BUILD,
    rootHtmlSha256,
    sourceObservation: {
      utc: new Date().toISOString(), root: sourceRoot,
      sha: execFileSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      ...workingTreeObservation(sourceRoot),
      limitation: 'Working tree observed when measuring. A dirty tree is not a reproducible clean release revision.',
    },
    buildId: fs.readFileSync(path.join(BUILD, 'BUILD_ID'), 'utf8').trim(),
    manifestMtimeUtc: fs.statSync(appRoot ? appManifestPath : path.join(BUILD, 'build-manifest.json')).mtime.toISOString(),
    methodology: 'Sum of each manifest-listed initial asset compressed separately with gzip level 9. '
      + 'Route-exclusive means absent from the root shell manifest; it is not the change versus an earlier version. '
      + 'Optional legacy polyfills, lazy chunks and HTTP transport headers are excluded.',
    initialJs: { files: initialJs, bytes: initialJs.reduce((sum, asset) => sum + asset.bytes, 0),
      gzipBytes: initialJs.reduce((sum, asset) => sum + asset.gzipBytes, 0) },
    routeExclusiveJs: { files: routeExclusiveJs,
      bytes: routeExclusiveJs.reduce((sum, asset) => sum + asset.bytes, 0),
      gzipBytes: routeExclusiveJs.reduce((sum, asset) => sum + asset.gzipBytes, 0) },
    initialCss: { files: css, gzipBytes: css.reduce((sum, asset) => sum + asset.gzipBytes, 0) },
  };
}

function compareBaseline(current) {
  const filename = process.env.LANDING_BASELINE_REPORT;
  if (!filename) return { status: 'NOT MEASURED', reason: 'No prior report was supplied; no version delta is inferred.',
    targetAdditionalGzipBytes: 60 * 1024 };
  assert.ok(path.isAbsolute(filename), 'LANDING_BASELINE_REPORT must be absolute.');
  const baseline = readJson(filename);
  assertBaselinePortal(PORTAL, baseline);
  assert.ok(Number.isFinite(baseline.bundle?.initialJs?.gzipBytes), 'Baseline needs a matching bundle report.');
  const delta = current.initialJs.gzipBytes - baseline.bundle.initialJs.gzipBytes;
  return { status: delta <= 60 * 1024 ? 'WITHIN TARGET' : 'EXCEEDS TARGET',
    baselineUtc: baseline.utc, baselineSha: baseline.sha, baselineBuildId: baseline.bundle.buildId,
    initialJsGzipDeltaBytes: delta, targetAdditionalGzipBytes: 60 * 1024,
    limitation: 'A difference between local build snapshots. Matching runtime, config and source scope must be reviewed.' };
}

// Compare observed lab distributions, not causal effects or field metrics.
function compareLabReports(current, baseline) {
  const unavailable = reason => ({ status: 'NOT COMPARABLE', reason });
  if (!current?.portal || current.portal !== baseline?.portal) return unavailable('Portal mismatch.');
  const a = current.performance;
  const b = baseline.performance;
  if (![a, b].every(p => p?.status === 'LOCAL LAB SAMPLES' &&
      p.allSamplesMatchMeasuredBuild === true && p.developmentHmrAllowed === false &&
      p.freshContexts === true && typeof p.reducedMotion === 'boolean' &&
      typeof p.browser === 'string' && p.browser.length > 0 &&
      Number.isFinite(p.cpuSlowdown) && p.cpuSlowdown > 0))
    return unavailable('Production-equivalent fresh lab samples required.');
  const conditions = p => [p.browser, p.cpuSlowdown, p.reducedMotion,
    p.network?.latencyMs, p.network?.downloadBytesPerSecond, p.network?.uploadBytesPerSecond];
  if (![a, b].every(p => [p.network?.latencyMs, p.network?.downloadBytesPerSecond,
      p.network?.uploadBytesPerSecond].every(Number.isFinite)) ||
      JSON.stringify(conditions(a)) !== JSON.stringify(conditions(b)))
    return unavailable('Browser or throttling conditions differ.');
  const environment = report => [report.environment?.node, report.environment?.platform, report.environment?.architecture];
  if (![current, baseline].every(report => environment(report).every(v => typeof v === 'string' && v.length > 0)) ||
      JSON.stringify(environment(current)) !== JSON.stringify(environment(baseline)))
    return unavailable('Runner environment differs or is missing.');
  if (!Array.isArray(a.samples) || !Array.isArray(b.samples) ||
      a.samples.length < 3 || a.samples.length !== b.samples.length)
    return unavailable('At least three samples with equal counts required.');
  const shape = sample => [sample.viewport?.width, sample.viewport?.height, sample.hardwareConcurrency];
  const samples = [...a.samples, ...b.samples];
  if (!samples.every(s => s.runtimeMatchesBuild === true && s.allowedDevelopmentHmrConnections === 0 &&
      shape(s).every(v => Number.isFinite(v) && v > 0) &&
      JSON.stringify(shape(s)) === JSON.stringify(shape(samples[0]))))
    return unavailable('Viewport, hardware concurrency or runtime identity differs.');
  const resourceMetrics = ['transferredBytes', 'encodedResourceBytes', 'resourceCount', 'scriptResourceCount'];
  const summarize = (list, key) => {
    const values = list.map(sample => sample[key]);
    const valid = resourceMetrics.includes(key)
      ? v => Number.isSafeInteger(v) && v >= 0
      : v => Number.isFinite(v) && v >= 0 && (key === 'cls' || v > 0);
    if (!values.every(valid)) return null;
    return { median: medianFinite(values), min: Math.min(...values), max: Math.max(...values) };
  };
  const metrics = {};
  for (const key of ['lcpMs', 'fcpMs', 'cls', ...resourceMetrics]) {
    const previous = summarize(b.samples, key);
    const observed = summarize(a.samples, key);
    if (!previous || !observed) { metrics[key] = null; continue; }
    metrics[key] = { baseline: previous, current: observed,
      medianDelta: observed.median - previous.median,
      rangesOverlap: observed.min <= previous.max && previous.min <= observed.max };
  }
  if (!metrics.lcpMs) return unavailable('Complete LCP samples required.');
  return { status: 'OBSERVED LAB DELTA', baselineSha: baseline.sha ?? null,
    currentSha: current.sha ?? null, samplesPerVersion: a.samples.length, metrics,
    limitation: 'Separate lab runs are not a paired A/B experiment; no causal or statistical significance claim.' };
}

// CLS session windows start at the first eligible shift, not navigation start.
function computeCls(shifts) {
  let maximum = 0;
  let sum = 0;
  let start = null;
  let previous = null;
  for (const shift of shifts.filter(item => !item.hadRecentInput).sort((a, b) => a.startTime - b.startTime)) {
    if (start === null || shift.startTime - previous >= 1000 || shift.startTime - start >= 5000) {
      start = shift.startTime;
      sum = 0;
    }
    sum += shift.value;
    maximum = Math.max(maximum, sum);
    previous = shift.startTime;
  }
  return maximum;
}

function medianFinite(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Runs inside the isolated browser. Record timing attribution, never text,
// query strings, headers or remote URLs.
function installLabObservers() {
  const localPath = value => {
    if (!value) return null;
    try {
      const url = new URL(value, location.href);
      return url.origin === location.origin && ['http:', 'https:'].includes(url.protocol)
        ? url.pathname : null;
    } catch { return null; }
  };
  // Keep the exact URL in this closure for matching only; never report it.
  let candidateUrl = null;
  const lab = window.__landingLab = {
    lcp: [], shifts: [], supported: PerformanceObserver.supportedEntryTypes, lcpCandidate: null,
    lcpImageTiming(navigation, resources) {
      // Only attribute a local image with an unambiguous resource timing entry.
      if (lab.lcpCandidate?.tag !== 'IMG' || !candidateUrl) return null;
      const matches = resources.filter(entry => entry.name === candidateUrl);
      if (matches.length !== 1) return null;
      const resource = matches[0];
      const ttfb = navigation?.responseStart;
      const start = resource.startTime;
      const end = resource.responseEnd;
      const render = lab.lcpCandidate.renderMs;
      // Early hints/preloads or unavailable timing can violate this ordering.
      // Do not invent a breakdown or clamp away that uncertainty.
      if (![ttfb, start, end, render].every(Number.isFinite) ||
          ttfb <= 0 || start < ttfb || end < start || render < end) return null;
      return {
        navigationResponseStartMs: ttfb,
        resourceStartDelayMs: start - ttfb,
        resourceElapsedMs: end - start,
        postResourceRenderDelayMs: render - end,
      };
    },
    passengerCabinEvidence(resources, image, viewportHeight, scrollTop) {
      if (!image) return null;
      const url = image.currentSrc || image.src;
      const path = localPath(url);
      // Only the approved local hashed asset is eligible. Never report arbitrary URLs.
      if (!path || !/^\/_next\/static\/media\/tad-driver-passenger-cabin-v1\.[\w-]+\.webp$/.test(path)) return null;
      const rect = image.getBoundingClientRect();
      const matches = resources.filter(entry => entry.name === url);
      return {
        loading: image.getAttribute('loading') === 'lazy' ? 'lazy' : 'other',
        viewportHeight, scrollTop, imageTop: rect.top, imageHeight: rect.height,
        distanceBelowViewport: Math.max(0, rect.top - viewportHeight),
        complete: image.complete, decoded: image.naturalWidth > 0,
        matchingResourceCount: matches.length,
        timing: matches.length === 1 ? {
          startMs: matches[0].startTime, endMs: matches[0].responseEnd,
          transferredBytes: matches[0].transferSize, encodedBytes: matches[0].encodedBodySize,
        } : null,
      };
    },
    resourceEvidence(resources) {
      const byType = new Map();
      for (const entry of resources) {
        const type = entry.initiatorType;
        const group = byType.get(type) || { type, count: 0, transferredBytes: 0 };
        group.count += 1;
        group.transferredBytes += entry.transferSize;
        byType.set(type, group);
      }
      return {
        byInitiatorType: [...byType.values()].sort((a, b) => b.transferredBytes - a.transferredBytes),
        largestLocalResources: resources.map(entry => ({
          path: localPath(entry.name), type: entry.initiatorType,
          transferredBytes: entry.transferSize, encodedBytes: entry.encodedBodySize,
          startMs: entry.startTime, endMs: entry.responseEnd,
        })).filter(entry => entry.path !== null)
          .sort((a, b) => b.transferredBytes - a.transferredBytes).slice(0, 5),
      };
    },
  };
  for (const type of ['largest-contentful-paint', 'layout-shift']) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (type === 'largest-contentful-paint') {
          lab.lcp.push(entry.startTime);
          candidateUrl = localPath(entry.url) === null ? null : new URL(entry.url, location.href).href;
          lab.lcpCandidate = {
            tag: entry.element?.tagName ?? null, path: localPath(entry.url),
            size: entry.size, loadMs: entry.loadTime, renderMs: entry.renderTime,
          };
        } else lab.shifts.push({ value: entry.value, startTime: entry.startTime,
          hadRecentInput: entry.hadRecentInput });
      }
    });
    observer.observe({ type, buffered: true });
  }
}

// Runs only in the local browser, after the initial navigation sample.
function installInteractionObserver() {
  const supported = PerformanceObserver.supportedEntryTypes.includes('event');
  const entries = [];
  let overflowed = false;
  const collect = records => {
    for (const entry of records) {
      if (!['keydown', 'keyup', 'click'].includes(entry.name) || !(entry.interactionId > 0)) continue;
      entries.push({ id: entry.interactionId, start: entry.startTime, duration: entry.duration });
      if (entries.length > 128) {
        entries.shift();
        overflowed = true;
      }
    }
  };
  const observer = supported ? new PerformanceObserver(list => collect(list.getEntries())) : null;
  observer?.observe({ type: 'event', durationThreshold: 16 });
  window.__landingInteractionLab = {
    begin() {
      if (observer) observer.takeRecords();
      entries.length = 0;
      overflowed = false;
      return performance.now();
    },
    finish(start, end) {
      if (observer) collect(observer.takeRecords());
      // A truncated sample cannot establish uniqueness or a complete count.
      if (overflowed) return { status: 'OVERFLOW', durationMs: null, interactionCount: null };
      const durations = new Map();
      for (const entry of entries) {
        if (!Number.isFinite(entry.start) || !Number.isFinite(entry.duration) ||
            entry.start < start || entry.start > end || entry.duration < 0) continue;
        durations.set(entry.id, Math.max(durations.get(entry.id) ?? 0, entry.duration));
      }
      const count = durations.size;
      return { status: !supported ? 'UNSUPPORTED' : count === 0 ? 'NOT OBSERVED' :
        count !== 1 ? 'AMBIGUOUS' : 'OBSERVED',
        durationMs: count === 1 && supported ? [...durations.values()][0] : null,
        interactionCount: count };
    },
  };
}

async function advertiserInteractionSample(page) {
  // The initial LCP/CLS snapshot has already been captured. Reject optional
  // analytics before any synthetic commercial interaction.
  await rejectCookies(page);
  await page.evaluate(installInteractionObserver);
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const actions = [
    { name: 'brand-key', control: page.locator('#hero-brand-name'), key: 'A',
      verify: () => page.waitForFunction(() =>
        document.querySelector('#hero-brand-name').value === 'A' &&
        document.querySelector('.landing-hero .landing-screen strong').textContent.startsWith('A')) },
    { name: 'screens-key', control: page.locator('#campaign-screens'), key: 'ArrowRight',
      verify: () => page.waitForFunction(() =>
        document.querySelector('#campaign-screens').value === '4' &&
        Number(document.querySelector('#budget-total').textContent.replace(/\D/g, '')) === 20000) },
    { name: 'production-key', control: page.locator('#campaign-production'), key: 'Space',
      verify: () => page.waitForFunction(() =>
        document.querySelector('#campaign-production').checked &&
        Number(document.querySelector('#budget-total').textContent.replace(/\D/g, '')) === 22500) },
    { name: 'qr-scan-key', control: page.locator('#interaccion-qr').getByRole('button', { name: 'Simular escaneo del QR', exact: true }), key: 'Enter',
      verify: () => page.waitForFunction(() =>
        document.querySelector('#interaccion-qr [data-qr-scan-state]').getAttribute('data-qr-scan-state') === 'complete') },
  ];
  const results = [];
  for (const action of actions) {
    await action.control.scrollIntoViewIfNeeded();
    await action.control.focus();
    await frames();
    const start = await page.evaluate(() => window.__landingInteractionLab.begin());
    await page.keyboard.press(action.key);
    const end = await page.evaluate(() => performance.now());
    await action.verify();
    await frames();
    const timing = await page.evaluate(({ start, end }) =>
      window.__landingInteractionLab.finish(start, end), { start, end });
    results.push({ action: action.name, stateVerified: true, ...timing });
  }
  return results;
}

// V8 block coverage includes nested unexecuted ranges inside executed functions.
// Counting the union of positive ranges alone overstates execution.
function countExecutedV8(functions, total) {
  if (!Array.isArray(functions) || !functions.length) return null;
  const unique = new Map();
  for (const fn of functions) {
    if (!Array.isArray(fn.ranges) || !fn.ranges.length) return null;
    for (const range of fn.ranges) {
      const { startOffset: start, endOffset: end, count } = range;
      if (![start, end, count].every(Number.isSafeInteger)
          || start < 0 || end <= start || end > total || count < 0) return null;
      const key = start + ':' + end;
      const existing = unique.get(key);
      // Identical bounds with conflicting execution states are ambiguous.
      if (existing && existing.executed !== (count > 0)) return null;
      unique.set(key, { start, end, executed: count > 0 });
    }
  }
  const ranges = [...unique.values()].sort((a, b) => a.start - b.start || b.end - a.end);
  const stack = [];
  let covered = 0;
  for (const range of ranges) {
    while (stack.length && stack.at(-1).end <= range.start) stack.pop();
    const parent = stack.at(-1);
    if (parent && range.end > parent.end) return null; // crossing, not nested
    const length = range.end - range.start;
    if (range.executed && !parent?.executed) covered += length;
    if (!range.executed && parent?.executed) covered -= length;
    stack.push(range);
  }
  return covered >= 0 && covered <= total ? covered : null;
}

// Coverage offsets are UTF-16 code units, not transferred or gzip bytes.
// Playwright exposes distinct CSS and V8 JavaScript coverage contracts.
function summarizeCoverage(entries, base, kind) {
  assert.ok(['js', 'css'].includes(kind));
  const files = [];
  let unavailableEntries = 0;
  for (const entry of entries) {
    let url;
    try { url = new URL(entry.url); } catch { continue; }
    if (url.origin !== base.origin || !url.pathname.startsWith('/_next/static/')
        || !url.pathname.endsWith('.' + kind)) continue;
    const source = kind === 'js' ? entry.source : entry.text;
    if (typeof source !== 'string' || !source.length) { unavailableEntries++; continue; }
    const total = source.length;
    let used;
    if (kind === 'js') {
      used = countExecutedV8(entry.functions, total);
    } else if (Array.isArray(entry.ranges)) {
      const ranges = entry.ranges.filter(r => Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end)
        && r.start >= 0 && r.end > r.start && r.end <= total).sort((a, b) => a.start - b.start);
      used = 0;
      let end = 0;
      for (const range of ranges) {
        used += Math.max(0, range.end - Math.max(end, range.start));
        end = Math.max(end, range.end);
      }
    }
    if (!Number.isSafeInteger(used)) { unavailableEntries++; continue; }
    files.push({ path: url.pathname, sourceCodeUnits: total, coveredCodeUnits: used });
  }
  const status = !files.length ? 'UNAVAILABLE' : unavailableEntries ? 'PARTIAL' : 'OBSERVED';
  return {
    status, entries: files.length, unavailableEntries,
    sourceCodeUnits: status === 'OBSERVED' ? files.reduce((sum, file) => sum + file.sourceCodeUnits, 0) : null,
    coveredCodeUnits: status === 'OBSERVED' ? files.reduce((sum, file) => sum + file.coveredCodeUnits, 0) : null,
    files: files.sort((a, b) => b.sourceCodeUnits - a.sourceCodeUnits),
  };
}

// Separate contexts avoid contaminating the timed navigation samples.
async function landingCoverage(browser, base, bundle) {
  const scenarios = [];
  for (const scenario of [
    { width: 390, height: 844, reducedMotion: 'reduce' },
    { width: 1440, height: 1000, reducedMotion: 'no-preference' },
  ]) {
    const context = await browser.newContext({
      viewport: { width: scenario.width, height: scenario.height },
      reducedMotion: scenario.reducedMotion, serviceWorkers: 'block',
    });
    try {
      const evidence = evidenceCollector();
      await guardContext(context, base, evidence);
      const page = await context.newPage();
      recordErrors(page, evidence);
      await page.coverage.startJSCoverage({ resetOnNavigation: true });
      await page.coverage.startCSSCoverage({ resetOnNavigation: true });
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.equal(response.status(), 200);
      assertPortalLinks(PORTAL, await page.locator('header a[href]').evaluateAll(nodes =>
        nodes.map(node => node.getAttribute('href'))));
      const scriptPaths = await page.locator('script[src]').evaluateAll(nodes =>
        nodes.map(node => new URL(node.src).pathname));
      assert.ok(runtimeIdentity({ rootHtmlSha256: bundle.rootHtmlSha256,
        responseBody: await response.body(), routeExclusiveJs: bundle.routeExclusiveJs.files,
        scriptPaths }).matches, 'Coverage requires the measured build.');
      await rejectCookies(page);
      if (PORTAL === 'advertiser') {
        await advertiserInteractionSampleWithoutConsentReset(page);
      } else {
        await page.locator('#driver-lab-ads').press('ArrowRight');
        assert.equal(await page.locator('#driver-lab-ads').inputValue(), '9');
        await page.locator('[data-driver-passenger-scene] img').scrollIntoViewIfNeeded();
      }
      await page.locator('#preguntas summary').first().press('Enter');
      assert.equal(await page.locator('#preguntas details').first().evaluate(el => el.open), true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const js = await page.coverage.stopJSCoverage();
      const css = await page.coverage.stopCSSCoverage();
      await assertNoSideEffects(context, evidence);
      const jsSummary = summarizeCoverage(js, base, 'js');
      const cssSummary = summarizeCoverage(css, base, 'css');
      // A green lab must not silently report zero entries for a hydrated portal.
      assert.ok(jsSummary.entries > 0 && jsSummary.files.some(file => file.coveredCodeUnits > 0),
        'No valid executed local JavaScript coverage was collected.');
      assert.ok(cssSummary.entries > 0 && cssSummary.files.some(file => file.coveredCodeUnits > 0),
        'No valid local CSS coverage was collected.');
      scenarios.push({ ...scenario, js: jsSummary, css: cssSummary });
    } finally {
      await context.close();
    }
  }
  return { status: 'LOCAL SELECTED JOURNEY COVERAGE', scenarios,
    limitation: 'Selected interactions only; unobserved code is not necessarily unused. Counts are source UTF-16 code units, not gzip or network bytes. Coverage is not a deletion list or a timing benchmark.' };
}

async function advertiserInteractionSampleWithoutConsentReset(page) {
  await page.locator('#campaign-screens').press('ArrowRight');
  assert.equal(await page.locator('#campaign-screens').inputValue(), '4');
  await page.locator('#campaign-production').press('Space');
  assert.equal(await page.locator('#campaign-production').isChecked(), true);
  // Exercise the cinematic section at three positions without asserting timing.
  const story = page.locator('#motion-story');
  for (const progress of [0.1, 0.5, 0.9]) {
    await story.evaluate((element, p) => {
      const rect = element.getBoundingClientRect();
      scrollTo({ top: scrollY + rect.top + Math.max(0, rect.height - innerHeight) * p,
        behavior: 'instant' });
    }, progress);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
}

// Observe desktop activation in fresh, throttled contexts without coverage
// instrumentation or user input. Keep these separate from mobile medians.
async function desktopActivationSamples(browser, base, bundle) {
  const samples = [];
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
      deviceScaleFactor: 1, reducedMotion, serviceWorkers: 'block' });
    try {
      const evidence = evidenceCollector();
      await guardContext(context, base, evidence);
      await context.addInitScript(installLabObservers);
      await context.addInitScript(() => {
        window.__tadFirstMotionReadyMs = null;
        const observer = new MutationObserver(() => {
          if (document.querySelector('#motion-story[data-motion-ready="true"]')) {
            window.__tadFirstMotionReadyMs = performance.now();
            observer.disconnect();
          }
        });
        observer.observe(document, { subtree: true, childList: true, attributes: true,
          attributeFilter: ['data-motion-ready'] });
      });
      const page = await context.newPage();
      recordErrors(page, evidence);
      const session = await context.newCDPSession(page);
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150,
        downloadThroughput: 200 * 1024, uploadThroughput: 75 * 1024, connectionType: 'cellular4g' });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/');
      assertPortalLinks(PORTAL, await page.locator('header a[href]').evaluateAll(nodes =>
        nodes.map(node => node.getAttribute('href'))));
      const scriptPaths = await page.locator('script[src]').evaluateAll(nodes =>
        nodes.map(node => new URL(node.src).pathname));
      if (reducedMotion === 'no-preference') {
        await page.locator('#motion-story[data-motion-ready="true"]').waitFor({ state: 'attached' });
        await page.waitForLoadState('networkidle');
      }
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const sample = await page.evaluate(() => {
        const lab = window.__landingLab;
        const story = document.querySelector('#motion-story');
        const rect = story.getBoundingClientRect();
        const resources = performance.getEntriesByType('resource');
        const scripts = resources.filter(entry => entry.initiatorType === 'script');
        return {
          viewport: { width: innerWidth, height: innerHeight },
          scrollTop: scrollY, observationEndMs: performance.now(),
          motionReadyMs: window.__tadFirstMotionReadyMs,
          stageCount: story.querySelectorAll('[data-tad-stage]').length,
          staticChapterCount: story.querySelectorAll('article').length,
          storyTop: rect.top, storyHeight: rect.height,
          lcpMs: lab.lcp.length ? lab.lcp.at(-1) : null,
          layoutShifts: lab.supported.includes('layout-shift') ? lab.shifts : null,
          scriptResourceCount: scripts.length,
          scriptTransferredBytes: scripts.reduce((sum, entry) => sum + entry.transferSize, 0),
          transferredBytes: resources.reduce((sum, entry) => sum + entry.transferSize, 0),
        };
      });
      assert.ok(runtimeIdentity({ rootHtmlSha256: bundle.rootHtmlSha256,
        responseBody: await response.body(), routeExclusiveJs: bundle.routeExclusiveJs.files,
        scriptPaths }).matches, 'Desktop activation requires the measured build.');
      assert.equal(sample.scrollTop, 0, 'Desktop activation sample must not scroll.');
      assert.equal(sample.staticChapterCount, 3);
      assert.equal(sample.stageCount, reducedMotion === 'reduce' ? 0 : 3);
      assert.equal(Number.isFinite(sample.motionReadyMs), reducedMotion === 'no-preference');
      sample.cls = sample.layoutShifts === null ? null : computeCls(sample.layoutShifts);
      // Keep numeric shift entries to distinguish observed timing from causation.
      samples.push({ reducedMotion, ...sample });
      await assertNoSideEffects(context, evidence);
    } finally {
      await context.close();
    }
  }
  return { status: 'LOCAL COLD DESKTOP ACTIVATION DIAGNOSTIC', cpuSlowdown: 4,
    network: { latencyMs: 150, downloadBytesPerSecond: 200 * 1024, uploadBytesPerSecond: 75 * 1024 },
    samples, limitation: 'One fresh sample per motion preference; no input, no coverage instrumentation. Ready time is observed DOM mutation delivery, not first animation paint. CLS includes all initial layout shifts, not causal attribution; no field or statistical claim.' };
}

// Current production webpack emits asynchronous numeric chunks as id.hash.js.
// Match only local async scripts, never initial manifest assets or API paths.
function isDeferredLandingChunk(url, base, initialScripts) {
  return url.origin === base.origin &&
    /^\/_next\/static\/chunks\/\d+\.[a-f0-9]+\.js$/.test(url.pathname) &&
    !initialScripts.has(url.pathname);
}

// A deterministic delivery gate models a user reaching the editorial CTA
// before the cinematic chunk arrives. This is a behavior diagnostic, not a
// network-speed or field CLS sample.
async function earlyCinematicNavigation(browser, base, bundle) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
    reducedMotion: 'no-preference', serviceWorkers: 'block' });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const initialScripts = new Set(bundle.initialJs.files.map(file => '/_next/' + file.file));
  const held = new Set();
  try {
    const evidence = evidenceCollector();
    await guardContext(context, base, evidence);
    const page = await context.newPage();
    recordErrors(page, evidence);
    const matches = url => isDeferredLandingChunk(url, base, initialScripts);
    await page.route(matches, async route => {
      assert.equal(route.request().method(), 'GET');
      held.add(new URL(route.request().url()).pathname);
      await gate;
      await route.fallback();
    });
    const [response] = await Promise.all([
      page.goto(base.href, { waitUntil: 'domcontentloaded', timeout: 60_000 }),
      page.waitForRequest(request => matches(new URL(request.url())), { timeout: 15_000 }),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(new URL(page.url()).pathname, '/');
    assertPortalLinks(PORTAL, await page.locator('header a[href]').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('href'))));
    const scriptPaths = await page.locator('script[src]').evaluateAll(nodes =>
      nodes.map(node => new URL(node.src).pathname));
    assert.ok(runtimeIdentity({ rootHtmlSha256: bundle.rootHtmlSha256,
      responseBody: await response.body(), routeExclusiveJs: bundle.routeExclusiveJs.files,
      scriptPaths }).matches, 'Early navigation requires the measured build.');
    await rejectCookies(page);
    const story = page.locator('#motion-story');
    const cta = story.getByRole('link', { name: 'Ver la interacción QR', exact: true });
    assert.equal(await story.locator('[data-tad-stage]').count(), 0);
    assert.equal(await story.locator('article:visible').count(), 3);
    assert.ok(held.size > 0, 'At least one deferred chunk must be held.');
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
    await cta.scrollIntoViewIfNeeded();
    await cta.focus();
    const snapshot = () => story.evaluate(section => {
      const links = [...section.querySelectorAll('a[href="#interaccion-qr"]')];
      const visible = links.filter(link => link.getClientRects().length > 0);
      const link = visible.length === 1 ? visible[0] : null;
      const rect = link?.getBoundingClientRect();
      return {
        scrollTop: scrollY, storyHeight: section.getBoundingClientRect().height,
        ready: section.getAttribute('data-motion-ready') === 'true',
        deferred: section.getAttribute('data-motion-deferred') === 'true',
        stageCount: section.querySelectorAll('[data-tad-stage]').length,
        visibleCtaCount: visible.length,
        ctaFocused: link !== null && document.activeElement === link,
        ctaTop: rect?.top ?? null, ctaBottom: rect?.bottom ?? null,
        ctaInViewport: !!rect && rect.top >= 0 && rect.bottom <= innerHeight,
      };
    });
    const before = await snapshot();
    assert.equal(before.ready, false);
    assert.equal(before.deferred, false);
    assert.equal(before.visibleCtaCount, 1);
    assert.equal(before.ctaFocused, true);
    assert.equal(before.ctaInViewport, true);
    release();
    await page.locator('#motion-story[data-motion-deferred="true"]').waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const after = await snapshot();
    assert.equal(after.ready, false);
    assert.equal(after.deferred, true);
    assert.equal(after.stageCount, 0);
    assert.equal(after.visibleCtaCount, 1);
    assert.equal(after.ctaFocused, true, 'Deferred activation must preserve the focused editorial CTA.');
    assert.equal(after.ctaInViewport, true);
    assert.equal(await story.locator('article:visible').count(), 3);
    // The same keyboard action must still reach the original destination.
    await cta.press('Enter');
    await page.waitForURL(url => url.origin === base.origin && url.pathname === '/' && url.hash === '#interaccion-qr');
    await assertNoSideEffects(context, evidence);
    return { status: 'LOCAL EARLY CINEMATIC NAVIGATION REGRESSION PASSED',
      heldChunkCount: held.size, before, after,
      focusPreserved: after.ctaFocused,
      scrollDeltaPx: after.scrollTop - before.scrollTop,
      limitation: 'One controlled keyboard-focus scenario with deferred local chunk delivery. Focus, visibility and CTA navigation are regression gates; scroll/geometry remain diagnostic. Not a timed navigation or field metric.' };
  } finally {
    release();
    await context.close();
  }
}

// Isolated markup counterfactual: never rewrite or navigate to a real application route.
async function driverHeroFixtureSample(browser, base, profile, live) {
  const context = await browser.newContext({ viewport: live.viewport, deviceScaleFactor: 2,
    reducedMotion: 'reduce', serviceWorkers: 'block', javaScriptEnabled: false });
  try {
    const evidence = evidenceCollector();
    await guardContext(context, base, evidence);
    const fixtureUrl = new URL('/__tad_driver_hero_counterfactual__', base);
    const html = heroFixture(base.origin, profile, live.renderedWidth);
    await context.route(fixtureUrl.href, route => route.request().method() === 'GET'
      ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      : route.abort('blockedbyclient'));
    const page = await context.newPage();
    recordErrors(page, evidence);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150,
      downloadThroughput: 200 * 1024, uploadThroughput: 75 * 1024, connectionType: 'cellular4g' });
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const response = await page.goto(fixtureUrl.href, { waitUntil: 'networkidle', timeout: 60_000 });
    assert.equal(response.status(), 200);
    assert.equal(page.url(), fixtureUrl.href);
    const image = page.locator('img');
    await image.evaluate(element => element.decode());
    const observed = await image.evaluate(element => ({
      origin: location.origin, currentSrc: element.currentSrc, renderedWidth: element.getBoundingClientRect().width,
      dpr: devicePixelRatio, complete: element.complete, naturalWidth: element.naturalWidth,
      resources: performance.getEntriesByType('resource').map(entry => ({
        name: entry.name, startTime: entry.startTime, responseEnd: entry.responseEnd,
        transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize,
      })),
    }));
    assert.equal(observed.dpr, 2);
    const hero = summarizeDriverHero(observed);
    assert.ok(hero, 'Counterfactual must decode the approved local image.');
    await assertNoSideEffects(context, evidence);
    return hero;
  } finally {
    await context.close();
  }
}

async function driverHeroCounterfactual(browser, base, emitted, samples) {
  const { getImageProps } = require('../apps/driver/node_modules/next/image');
  const profiles = createHeroProfiles(base.origin, emitted, getImageProps);
  const pairs = [];
  for (const live of samples) {
    const legacy = await driverHeroFixtureSample(browser, base, profiles.legacy, live);
    const current = await driverHeroFixtureSample(browser, base, profiles.current, live);
    pairs.push({ viewport: live.viewport, legacy, current, ...compareHeroPair(live, legacy, current) });
  }
  return { status: pairs.every(pair => pair.status === 'COMPARABLE') ? 'COMPARABLE' : 'PARTIAL',
    pairs, freshContexts: true, deviceScaleFactor: 2, cpuSlowdown: 4,
    network: { latencyMs: 150, downloadBytesPerSecond: 204800, uploadBytesPerSecond: 76800 },
    limitations: ['Same-build isolated markup counterfactual, not a historical build comparison.',
      'Actual Next optimizer and generated candidates; current fixture must match live selected variant and encoded bytes.',
      'One observation per profile and width. No full-page timing or field metric claim.',
      'Optimizer disk cache may be warm; do not attribute timing deltas to sizes.'] };
}

// Separate cold-context diagnostic; do not mix with the standard mobile medians.
async function driverHeroResponsiveSamples(browser, base, bundle) {
  const samples = [];
  const compare = process.env.LANDING_MEASURE_DRIVER_HERO_COUNTERFACTUAL === 'true';
  let emitted;
  for (const width of DRIVER_HERO_WIDTHS) {
    const context = await browser.newContext({ viewport: { width, height: 844 },
      deviceScaleFactor: 2, reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      const evidence = evidenceCollector();
      await guardContext(context, base, evidence);
      const page = await context.newPage();
      recordErrors(page, evidence);
      const session = await context.newCDPSession(page);
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150,
        downloadThroughput: 200 * 1024, uploadThroughput: 75 * 1024, connectionType: 'cellular4g' });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/');
      assertPortalLinks('driver', await page.locator('header a[href]').evaluateAll(elements =>
        elements.map(element => element.getAttribute('href'))));
      const scriptPaths = await page.locator('script[src]').evaluateAll(elements =>
        elements.map(element => new URL(element.src).pathname));
      const identity = runtimeIdentity({ rootHtmlSha256: bundle.rootHtmlSha256,
        responseBody: await response.body(), routeExclusiveJs: bundle.routeExclusiveJs.files, scriptPaths });
      assert.ok(identity.matches, 'Responsive diagnostic must match the measured Driver build.');
      const image = page.locator('section[aria-labelledby="hero-title"] figure img');
      await image.evaluate(element => element.decode());
      const observed = await image.evaluate(element => ({
        origin: location.origin, currentSrc: element.currentSrc, renderedWidth: element.getBoundingClientRect().width,
        dpr: devicePixelRatio, complete: element.complete, naturalWidth: element.naturalWidth,
        resources: performance.getEntriesByType('resource').map(entry => ({
          name: entry.name, startTime: entry.startTime, responseEnd: entry.responseEnd,
          transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize,
        })),
      }));
      assert.equal(observed.dpr, 2);
      const hero = summarizeDriverHero(observed);
      assert.ok(hero, 'Responsive diagnostic must observe the decoded local Next hero image.');
      if (compare) {
        const attrs = await image.evaluate(element => ({ src: element.getAttribute('src'),
          srcSet: element.getAttribute('srcset'), sizes: element.getAttribute('sizes') }));
        if (emitted) assert.deepEqual(attrs, emitted, 'Hero candidates must be stable across widths.');
        else emitted = attrs;
      }
      await assertNoSideEffects(context, evidence);
      samples.push({ viewport: { width, height: 844 }, runtimeMatchesBuild: identity.matches, ...hero });
    } finally {
      await context.close();
    }
  }
  const counterfactual = compare ? await driverHeroCounterfactual(browser, base, emitted, samples)
    : { status: 'NOT RUN', reason: 'Opt-in isolated comparison not requested.' };
  return { status: 'OBSERVED', samples, counterfactual, freshContexts: true, deviceScaleFactor: 2,
    cpuSlowdown: 4, network: { latencyMs: 150, downloadBytesPerSecond: 204800, uploadBytesPerSecond: 76800 },
    limitations: ['One observation per width; not mobile median or field metrics.',
      'Current build only; compare with independently measured baseline using identical conditions.',
      'Missing or ambiguous selected resource timing is null. Observed widths may include preload or replacement requests.'] };
}

async function browserSamples(base, bundle) {
  const count = Number(process.env.LANDING_MEASURE_SAMPLES || 3);
  assert.ok(Number.isInteger(count) && count >= 1 && count <= 5, 'Sample count must be 1..5.');
  const browser = await loadChromium().launch({ headless: true });
  const samples = [];
  const developmentAllowed = process.env.LANDING_ALLOW_DEV_HMR === 'true';
  let userAgent;
  let driverHeroResponsive = { status: 'NOT RUN', reason: 'Only the production-equivalent Driver lab measures responsive hero variants.' };
  let coverage = { status: 'NOT RUN', reason: 'Development mode does not provide comparable build coverage.' };
  let desktopActivation = { status: 'NOT RUN', reason: 'Only the production-equivalent advertiser lab measures cinematic activation.' };
  let earlyNavigation = { status: 'NOT RUN', reason: 'Only the production-equivalent advertiser lab measures early cinematic navigation.' };
  try {
    for (let index = 0; index < count; index += 1) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 },
        deviceScaleFactor: 1, isMobile: true, hasTouch: true,
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const evidence = evidenceCollector();
      await guardContext(context, base, evidence);
      await context.addInitScript(installLabObservers);
      const page = await context.newPage();
      recordErrors(page, evidence);
      const session = await context.newCDPSession(page);
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150,
        downloadThroughput: 200 * 1024, uploadThroughput: 75 * 1024, connectionType: 'cellular4g' });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/');
      await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
      assertPortalLinks(PORTAL, await page.locator('header a[href]').evaluateAll(elements =>
        elements.map(element => element.getAttribute('href'))));
      const scriptPaths = await page.locator('script[src]').evaluateAll(elements =>
        elements.map(element => new URL(element.src).pathname));
      // Two rendered frames flush entries already delivered by the browser; no arbitrary sleep.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const sample = await page.evaluate(() => {
        const lab = window.__landingLab;
        const navigation = performance.getEntriesByType('navigation')[0];
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        const resources = performance.getEntriesByType('resource');
        return {
          lcpMs: lab.lcp.length ? lab.lcp.at(-1) : null,
          lcpCandidate: lab.lcpCandidate,
          lcpImageTiming: lab.lcpImageTiming(navigation, resources),
          resourceEvidence: lab.resourceEvidence(resources),
          passengerCabinEvidence: lab.passengerCabinEvidence(resources,
            document.querySelector('[data-driver-passenger-scene] img'), innerHeight, scrollY),
          layoutShifts: lab.supported.includes('layout-shift') ? lab.shifts : null,
          fcpMs: fcp?.startTime ?? null,
          domContentLoadedMs: navigation.domContentLoadedEventEnd,
          loadMs: navigation.loadEventEnd,
          resourceCount: resources.length,
          transferredBytes: resources.reduce((sum, entry) => sum + entry.transferSize, 0),
          encodedResourceBytes: resources.reduce((sum, entry) => sum + entry.encodedBodySize, 0),
          scriptResourceCount: resources.filter(entry => entry.initiatorType === 'script').length,
          viewport: { width: innerWidth, height: innerHeight },
          userAgent: navigator.userAgent,
          hardwareConcurrency: navigator.hardwareConcurrency,
        };
      });
      // Read the navigation body after collecting timings. The browser returns
      // decoded bytes, matching Next's static HTML file rather than wire gzip.
      const identity = runtimeIdentity({
        rootHtmlSha256: bundle.rootHtmlSha256,
        responseBody: await response.body(),
        routeExclusiveJs: bundle.routeExclusiveJs.files,
        scriptPaths,
      });
      const runtimeMatchesBuild = identity.matches;
      assert.ok(runtimeMatchesBuild || developmentAllowed,
        'Running root does not match the measured build: ' + JSON.stringify(identity));
      sample.cls = sample.layoutShifts === null ? null : computeCls(sample.layoutShifts);
      delete sample.layoutShifts;
      userAgent = sample.userAgent;
      delete sample.userAgent;
      samples.push({ iteration: index + 1, runtimeMatchesBuild, buildIdentity: identity,
        allowedDevelopmentHmrConnections: evidence.devHmr.length, ...sample });
      if (PORTAL === 'advertiser') {
        samples.at(-1).interactionDiagnostics = await advertiserInteractionSample(page);
      }
      await assertNoSideEffects(context, evidence);
      await context.close();
    }
    if (!developmentAllowed && PORTAL === 'advertiser') {
      desktopActivation = await desktopActivationSamples(browser, base, bundle);
      earlyNavigation = await earlyCinematicNavigation(browser, base, bundle);
    }
    if (!developmentAllowed && PORTAL === 'driver') driverHeroResponsive = await driverHeroResponsiveSamples(browser, base, bundle);
    if (!developmentAllowed) coverage = await landingCoverage(browser, base, bundle);
  } finally {
    await browser.close();
  }
  const median = key => medianFinite(samples.map(sample => sample[key]));
  return { status: developmentAllowed ? 'DEVELOPMENT LOCAL LAB SAMPLES' : 'LOCAL LAB SAMPLES', browser: userAgent,
    developmentHmrAllowed: developmentAllowed,
    allSamplesMatchMeasuredBuild: samples.every(sample => sample.runtimeMatchesBuild),
    network: { latencyMs: 150, downloadBytesPerSecond: 200 * 1024, uploadBytesPerSecond: 75 * 1024 },
    cpuSlowdown: 4, freshContexts: true, reducedMotion: true, samples, coverage, desktopActivation, earlyNavigation, driverHeroResponsive,
    median: { lcpMs: median('lcpMs'), cls: median('cls'), fcpMs: median('fcpMs') },
    limitations: ['Not Lighthouse; no Lighthouse scores are claimed.', 'Not real Android hardware or field p75.',
      'No field or lab INP claim: selected synthetic keyboard interactions are diagnostic only.',
      'Interaction diagnostics run after initial navigation metrics, with optional cookies rejected; Event Timing threshold 16 ms and browser rounding apply. Missing, ambiguous or truncated samples have null durations, not zero.',
      ...(developmentAllowed ? ['Development mode is explicitly permitted. These timings do not certify the production build or production performance budgets.'] : []),
      'Cookie prompt is part of the fresh visitor page.', 'Local transport compression/config may differ from deployment.',
      'Static HTML identity verifies the root response, not the bytes of every served chunk.',
      'LCP and CLS reflect the initial viewport through network idle, not the entire visit.',
      'Driver passenger cabin geometry is sampled after network idle, not at request start. Missing or ambiguous resource timing is null, not evidence of zero transfer.',
      'LCP image timing is diagnostic, not CPU/decode attribution; null when local resource matching or chronological ordering is unavailable.'] };
}

async function main() {
  const bundleOnly = process.env.LANDING_MEASURE_BUNDLE_ONLY === 'true';
  const base = bundleOnly ? null : localBaseUrl(process.env.LANDING_BASE_URL);
  const bundle = bundleMeasurement();
  const report = { utc: new Date().toISOString(), sha: gitSha(), portal: PORTAL,
    ...workingTreeObservation(ROOT),
    environment: { node: process.version, platform: process.platform, architecture: process.arch },
    baseUrl: base?.href || null, bundle, comparison: compareBaseline(bundle),
    performance: bundleOnly ? { status: 'NOT RUN', reason: 'Bundle-only snapshot requested.' } : await browserSamples(base, bundle) };
  report.performanceComparison = process.env.LANDING_BASELINE_REPORT
    ? compareLabReports(report, readJson(process.env.LANDING_BASELINE_REPORT))
    : { status: 'NOT MEASURED', reason: 'No prior report supplied.' };
  if (process.env.LANDING_MEASURE_REPORT) {
    const filename = process.env.LANDING_MEASURE_REPORT;
    assert.ok(path.isAbsolute(filename), 'LANDING_MEASURE_REPORT must be absolute.');
    outsideDirectory(path.dirname(filename), 'LANDING_MEASURE_REPORT parent');
    fs.writeFileSync(filename, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

module.exports = { computeCls, medianFinite, runtimeIdentity, measurementPortal, resolveBuildDirectory,
  assertPortalLinks, assertBaselinePortal, workingTreeObservation, installLabObservers, compareLabReports, installInteractionObserver, summarizeCoverage, isDeferredLandingChunk };

if (require.main === module) main().catch(error => {
  process.stderr.write(`FAIL ${error.message}\n`);
  process.exitCode = 1;
});
