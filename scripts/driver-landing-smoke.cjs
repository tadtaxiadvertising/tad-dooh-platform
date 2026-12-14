#!/usr/bin/env node
'use strict';

// Read-only local smoke. Does not start servers or navigate into login/registration.
// DRIVER_LANDING_BASE_URL=http://127.0.0.1:3004 node scripts/driver-landing-smoke.cjs
// Optional DRIVER_LANDING_SCREENSHOT_DIR must be an absolute path outside this repo.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertInlineCookieSettings, VIEWPORT_WIDTHS, assertOpaque, assertNoHorizontalOverflow,
  assertCssZoomReflow, monetaryAmount, setRangeWithKeyboard, installAmountFeedbackProbe,
  assertAmountFeedback } = require('./landing-browser-contracts.cjs');
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// Keep the shared stress cases and include every width requested in issue #249.
const DRIVER_VIEWPORT_WIDTHS = [...new Set([...VIEWPORT_WIDTHS, 375, 428])].sort((a, b) => a - b);
const results = [];

function localUrl(raw) {
  assert.ok(raw, 'Set DRIVER_LANDING_BASE_URL explicitly.');
  const url = new URL(raw);
  assert.ok(['http:', 'https:'].includes(url.protocol) && LOOPBACK.has(url.hostname),
    'DRIVER_LANDING_BASE_URL must be HTTP(S) loopback.');
  assert.ok(!url.username && !url.password, 'URL credentials are forbidden.');
  assert.equal(url.pathname, '/', 'Use the local site root.');
  assert.ok(!url.search && !url.hash, 'Use a URL without query or fragment.');
  return url;
}

function chromium() {
  const bundled = path.join(os.homedir(), '.cache', 'codex-runtimes',
    'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright');
  for (const candidate of ['playwright', '@playwright/test', bundled]) {
    try {
      const api = require(candidate);
      if (api.chromium) return api.chromium;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('Playwright unavailable. No installation was attempted.');
}

function screenshotDirectory() {
  const supplied = process.env.DRIVER_LANDING_SCREENSHOT_DIR;
  if (!supplied) return null;
  assert.ok(path.isAbsolute(supplied), 'Screenshot directory must be absolute.');
  const directory = path.resolve(supplied);
  const relative = path.relative(path.resolve(__dirname, '..'), directory);
  assert.ok(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative),
    'Screenshots must be written outside the repository.');
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

async function check(name, action) {
  await action();
  results.push(name);
  process.stdout.write(`PASS ${name}\n`);
}

async function guardContext(context, base, effects) {
  await context.addInitScript(() => {
    window.__driverLandingEffects = { registrations: [] };
    if ('serviceWorker' in navigator) {
      Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true,
        value: script => {
          window.__driverLandingEffects.registrations.push(String(script).split('?')[0]);
          return Promise.reject(new Error('Public landing must not register a service worker.'));
        },
      });
    }
  });
  context.on('serviceworker', worker => effects.workers.push(worker.url().split('?')[0]));
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    const address = `${target.origin}${target.pathname}`;
    if (['data:', 'blob:'].includes(target.protocol)) return route.continue();
    if (target.origin !== base.origin) {
      effects.remote.push(address);
      return route.abort('blockedbyclient');
    }
    if (!['GET', 'HEAD'].includes(route.request().method()) || target.pathname === '/api'
      || ['/api/', '/auth/v1/', '/rest/v1/', '/realtime/']
        .some(prefix => target.pathname.startsWith(prefix))) {
      effects.api.push(address);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  assert.equal(typeof context.routeWebSocket, 'function', 'This smoke requires WebSocket interception.');
  await context.routeWebSocket(/.*/, socket => {
    const target = new URL(socket.url());
    const hmrAllowed = process.env.DRIVER_LANDING_ALLOW_DEV_HMR === 'true'
      || process.env.LANDING_ALLOW_DEV_HMR === 'true';
    const developmentHmr = hmrAllowed && ['ws:', 'wss:'].includes(target.protocol)
      && target.hostname === base.hostname && target.port === base.port
      && !target.username && !target.password && target.pathname === '/_next/webpack-hmr';
    if (developmentHmr) socket.connectToServer();
    else {
      effects.remote.push(`${target.origin}${target.pathname}`);
      socket.close();
    }
  });
}

function recordErrors(page, errors, failedRequests, contextLabel) {
  // Record only local image paths and numeric variant widths, never raw URLs
  // or arbitrary query values. Preserve every failure in the final assertion.
  const requests = new WeakMap();
  const describe = request => {
    const url = new URL(request.url());
    const detail = { path: url.pathname, resourceType: request.resourceType(),
      context: contextLabel, viewport: page.viewportSize() };
    if (url.pathname === '/_next/image') {
      const asset = url.searchParams.get('url') || '';
      const width = url.searchParams.get('w') || '';
      if (/^\/_next\/static\/media\/[\w.-]+$/.test(asset)) detail.asset = asset;
      if (/^\d{1,5}$/.test(width)) detail.variantWidth = Number(width);
    }
    return detail;
  };
  page.on('request', request => requests.set(request, describe(request)));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('requestfailed', request => failedRequests.push({
    ...(requests.get(request) || describe(request)),
    failedViewport: page.viewportSize(), error: request.failure()?.errorText,
  }));
  page.on('response', response => {
    if (response.status() >= 400) failedRequests.push({
      ...(requests.get(response.request()) || describe(response.request())), status: response.status(),
    });
  });
}

// Normal-width mobile navigation. The separate zoom contract permits wrapping.
async function assertDriverMobileHeader(page, label) {
  const width = page.viewportSize().width;
  if (width > 580) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  const geometry = await page.locator('header').evaluate(header => {
    const rect = node => {
      const box = node.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right,
        height: box.height, centerY: (box.top + box.bottom) / 2 };
    };
    return { header: rect(header), targets: [
      header.querySelector('a[href="/"]'), header.querySelector('details summary'),
      header.querySelector('a[href="/driver/login"]'),
    ].map(rect) };
  });
  const detail = label + ': ' + JSON.stringify(geometry);
  assert.ok(geometry.header.height <= 88, 'Mobile header must remain compact: ' + detail);
  for (const target of geometry.targets) {
    assert.ok(target.height >= 44, 'Mobile header target must remain touch accessible: ' + detail);
    assert.ok(target.top >= geometry.header.top + 6 && target.bottom <= geometry.header.bottom - 6,
      'Mobile header must preserve vertical padding: ' + detail);
    assert.ok(target.left >= -1 && target.right <= width + 1, 'Mobile header target must fit: ' + detail);
    assert.ok(Math.abs(target.centerY - geometry.targets[0].centerY) <= 2,
      'Normal-width mobile header targets should share one row: ' + detail);
  }
  process.stdout.write('DRIVER_MOBILE_HEADER ' + detail + '\n');
}

// Observe mobile hero geometry independently of the narrow 844px acceptance gate.
async function observeDriverHeroViewport(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  return page.locator('section[aria-labelledby="hero-title"]').evaluate(hero => {
    const image = hero.querySelector('figure img').getBoundingClientRect();
    const cta = hero.querySelector('a[href="#calculadora"]').getBoundingClientRect();
    const targets = [...hero.querySelectorAll('a[href="#calculadora"], a[href="#condiciones"], a[href="/register"]')]
      .map(node => node.getBoundingClientRect().height);
    return { imageTop: image.top, imageBottom: image.bottom, imageHeight: image.height,
      visibleRatio: image.height > 0 ? Math.max(0, Math.min(innerHeight, image.bottom) - Math.max(0, image.top)) / image.height : null,
      ctaTop: cta.top, ctaBottom: cta.bottom, viewportHeight: innerHeight, targets };
  });
}

// Retain the original gate for 320/360x844, observe the other mobile widths.
async function assertDriverNarrowHeroViewport(page, label) {
  const { width, height } = page.viewportSize();
  if (![320, 360, 375, 390, 428, 430].includes(width)) return;
  const geometry = await observeDriverHeroViewport(page);
  const detail = label + ': ' + JSON.stringify(geometry);
  if (height !== 844 || ![320, 360].includes(width)) {
    process.stdout.write('DRIVER_HERO_VIEWPORT ' + detail + '\n');
    return;
  }
  assert.ok(geometry.imageHeight > 0 && geometry.visibleRatio >= 0.95,
    'Narrow mobile first viewport should show at least 95% of the product image: ' + detail);
  assert.ok(geometry.ctaTop >= 0 && geometry.ctaBottom <= geometry.viewportHeight,
    'Primary CTA must remain within the first viewport: ' + detail);
  assert.equal(geometry.targets.length, 2, 'Both hero actions must remain available: ' + detail);
  assert.ok(geometry.targets.every(height => height >= 44), 'Hero actions remain touch accessible: ' + detail);
  process.stdout.write('DRIVER_NARROW_HERO ' + detail + '\n');
}

// Compare the same width at normal and compact heights. Keep content readable;
// the smallest screens may still need scrolling to reach the complete photo.
async function observeDriverCompactHeights(page, label, screenshots) {
  const original = page.viewportSize();
  try {
    for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 },
      { width: 390, height: 667 }]) {
      await page.setViewportSize({ width: viewport.width, height: 844 });
      const normal = await observeDriverHeroViewport(page);
      await page.setViewportSize(viewport);
      const scenario = label + ' ' + viewport.width + 'x' + viewport.height;
      const geometry = await observeDriverHeroViewport(page);
      const imageEarlierPx = normal.imageTop - geometry.imageTop;
      assert.ok(imageEarlierPx >= 12, scenario + ': reclaim vertical whitespace without requiring a full photo above fold.');
      assert.ok(Math.abs(normal.imageHeight - geometry.imageHeight) <= 1, scenario + ': preserve photo scale.');
      assert.ok(geometry.ctaTop >= 0 && geometry.ctaBottom <= geometry.viewportHeight &&
        geometry.ctaBottom <= normal.ctaBottom, scenario + ': primary action stays visible and no later.');
      assert.deepEqual(geometry.targets, normal.targets, scenario + ': preserve touch target dimensions.');
      assert.ok(geometry.targets.every(height => height >= 44), scenario + ': touch targets remain accessible.');
      process.stdout.write('DRIVER_COMPACT_HERO ' + scenario + ': ' + JSON.stringify({ ...geometry, imageEarlierPx }) + '\n');
      await assertNoHorizontalOverflow(page, scenario);
      if (screenshots) await page.screenshot({ path: path.join(screenshots,
        'driver-landing-compact-' + viewport.width + 'x' + viewport.height + '-' + label + '.png') });
    }
  } finally {
    await page.setViewportSize(original);
    await page.evaluate(() => scrollTo(0, 0));
  }
}

async function assertEditorialReadingScale(page, paragraphs, label) {
  const original = page.viewportSize();
  try {
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      const questions = page.locator('#preguntas summary');
      assert.ok(await questions.count() > 0);
      for (const question of await questions.all()) {
        const geometry = await question.evaluate(el => {
          const style = getComputedStyle(el);
          const bounds = el.getBoundingClientRect();
          return { font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight),
            height: bounds.height, fits: el.scrollWidth <= el.clientWidth + 1 };
        });
        assert.equal(geometry.font, 16, label + ': FAQ question font at ' + width);
        assert.ok(geometry.line >= 24 && geometry.height >= 44 && geometry.fits,
          label + ': readable and tappable FAQ at ' + width);
      }
      // Measure styles without changing disclosure state or emitting clicks.
      for (const selector of paragraphs) {
        const copy = page.locator(selector);
        assert.ok(await copy.count() > 0, label + ': missing ' + selector);
        const styles = await copy.evaluateAll(nodes => nodes.map(el => {
          const style = getComputedStyle(el);
          return [parseFloat(style.fontSize), parseFloat(style.lineHeight)];
        }));
        assert.ok(styles.every(([font, line]) => font === 15 && line >= 26),
          label + ': editorial reading scale ' + selector + ' at ' + width);
      }
      await assertNoHorizontalOverflow(page, label + ': editorial copy ' + width);
    }
  } finally {
    if (original) await page.setViewportSize(original);
    await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
  }
}

async function assertPrimaryActionPalette(page, actions) {
  const ink = 'rgb(23, 23, 23)';
  const yellow = 'rgb(255, 212, 0)';
  const hoverYellow = 'rgb(255, 229, 108)';
  for (const action of actions) {
    assert.equal(await action.count(), 1);
    await action.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    const palette = () => action.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor, parseFloat(style.minHeight)];
    });
    const normal = await palette();
    assert.deepEqual(normal.slice(0, 2), [ink, yellow]);
    assert.ok(normal[2] >= 44);
    await action.hover();
    const hover = await palette();
    assert.deepEqual(hover.slice(0, 2), [ink, hoverYellow]);
    assert.equal(hover[2], normal[2]);
    await page.mouse.move(0, 0);
    assert.deepEqual(await palette(), normal);
  }
}

async function assertPassengerScene(page, base, label) {
  const scene = page.locator('[data-driver-passenger-scene]');
  const order = await scene.evaluate(element => {
    const section = element.closest('section');
    const chapters = [...section.querySelectorAll('[data-driver-benefit-chapter]')];
    const next = section.querySelector('a[href="#calculadora"]');
    const following = (from, to) => !!(from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING);
    return { chapters: chapters.length,
      sourceOrder: chapters.every(chapter => following(chapter, element)) && !!next && following(element, next),
      visualOrder: chapters.every(chapter => chapter.getBoundingClientRect().bottom <= element.getBoundingClientRect().top + 1)
        && !!next && element.getBoundingClientRect().bottom <= next.getBoundingClientRect().top + 1 };
  });
  assert.deepEqual(order, { chapters: 3, sourceOrder: true, visualOrder: true },
    label + ': cabin proof follows benefits and precedes calculator action');
  const image = scene.locator('img');
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(async element => { await element.decode(); });
  const data = await image.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { src: element.currentSrc, naturalWidth: element.naturalWidth,
      naturalHeight: element.naturalHeight, width: rect.width, height: rect.height,
      left: rect.left, right: rect.right, viewport: innerWidth, loading: element.getAttribute('loading'),
      shadow: style.boxShadow, filter: style.filter, transform: style.transform };
  });
  assert.ok(data.naturalWidth > 0 && data.naturalHeight > 0, label + ': cabin decodes');
  assert.ok(data.width > 0 && data.height > 0 && data.left >= -1 && data.right <= data.viewport + 1,
    label + ': cabin stays within the viewport');
  assert.ok(Math.abs(data.width / data.height - data.naturalWidth / data.naturalHeight) < 0.03,
    label + ': cabin is not cropped');
  assert.equal(data.loading, 'lazy');
  assert.notEqual(data.shadow, 'none', label + ': cabin has editorial depth');
  assert.equal(data.filter, 'none', label + ': no photographic recoloring');
  assert.equal(data.transform, 'none', label + ': cabin framing remains stable');
  const request = new URL(data.src, base);
  assert.equal(request.origin, base.origin);
  // This small pre-optimized WebP has one immutable source at every viewport.
  assert.ok(request.pathname.startsWith('/_next/static/media/tad-driver-passenger-cabin-v1.') && request.pathname.endsWith('.webp'));
  assert.equal(request.search, '');
  assert.equal(await image.getAttribute('srcset'), null);
  assert.equal(await image.getAttribute('sizes'), null);
  const caption = scene.locator('figcaption');
  assert.match(await caption.innerText(), /Imagen ilustrativa/);
  await assertOpaque(caption, label + ': passenger caption');
  if (await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)) {
    assert.equal(await caption.evaluate(el => getComputedStyle(el).animationName), 'none');
  }
}

async function assertHeroImage(page, base, label) {
  const image = page.locator('section[aria-labelledby="hero-title"] figure img');
  await assertOpaque(image, `${label}: approved taxi image`);
  await image.evaluate(async element => { await element.decode(); });
  const source = await image.evaluate(element => ({
    currentSrc: element.currentSrc, complete: element.complete,
    width: element.naturalWidth, height: element.naturalHeight,
    alt: element.alt, loading: element.getAttribute('loading'),
    preloaded: [...document.querySelectorAll('link[rel="preload"][as="image"]')].some(link =>
      (element.srcset && link.getAttribute('imagesrcset') === element.srcset)
      || link.href === element.currentSrc),
  }));
  assert.equal(source.complete, true, `${label}: image must finish loading.`);
  assert.ok(source.width > 0 && source.height > 0, `${label}: image must decode to real pixels.`);
  const alpha = await image.evaluate(element => {
    // Inspect decoded pixels from the delivered variant, including Next's
    // optimized response; a PNG extension or alpha channel alone proves nothing.
    const canvas = document.createElement('canvas');
    canvas.width = element.naturalWidth;
    canvas.height = element.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas is unavailable for the taxi transparency check.');
    context.drawImage(element, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let transparent = 0;
    let opaque = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] === 0) transparent++;
      if (pixels[index] >= 250) opaque++;
    }
    const total = canvas.width * canvas.height;
    return { transparentRatio: transparent / total, opaqueRatio: opaque / total };
  });
  assert.ok(alpha.transparentRatio > 0.05,
    `${label}: more than 5% of delivered pixels must be fully transparent; got ${alpha.transparentRatio}.`);
  assert.ok(alpha.opaqueRatio > 0.05,
    `${label}: more than 5% of delivered pixels must preserve opaque taxi/callout content; got ${alpha.opaqueRatio}.`);
  const requested = new URL(source.currentSrc, base);
  assert.equal(requested.origin, base.origin, `${label}: load the taxi from the local site.`);
  const media = new URL(requested.pathname === '/_next/image'
    ? requested.searchParams.get('url') : requested.href, base);
  assert.equal(media.origin, base.origin);
  assert.match(media.pathname, /^\/_next\/static\/media\/tad-driver-taxi-headrest\.[^/]+\.png$|^\/tad-driver-taxi-headrest\.png$/,
    `${label}: the browser must load the checked-in taxi asset, not an inline or remote substitute.`);
  assert.match(source.alt, /detrás del reposacabezas del copiloto/i);
  await image.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const geometry = await image.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const crop = [];
    for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const bounds = ancestor.getBoundingClientRect();
      const ancestorStyle = getComputedStyle(ancestor);
      if (/hidden|clip|scroll|auto/.test(ancestorStyle.overflowX)
        && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) crop.push('horizontal');
      if (/hidden|clip|scroll|auto/.test(ancestorStyle.overflowY)
        && (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)) crop.push('vertical');
    }
    const scale = style.objectFit === 'cover'
      ? Math.max(rect.width / element.naturalWidth, rect.height / element.naturalHeight)
      : Math.min(rect.width / element.naturalWidth, rect.height / element.naturalHeight);
    const occluded = [];
    // Sample both sides, the upper callout region and the taxi body after scrolling
    // the photograph into view. A visible box alone can still have an overlay.
    for (const [x, y] of [[0.1, 0.1], [0.5, 0.2], [0.9, 0.1], [0.1, 0.8], [0.5, 0.8], [0.9, 0.8]]) {
      const target = document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y);
      if (target !== element) occluded.push([x, y, target?.tagName]);
    }
    return { width: rect.width, height: rect.height, left: rect.left, right: rect.right,
      fit: style.objectFit, crop, occluded, intrinsicRatio: element.naturalWidth / element.naturalHeight,
      paintedWidth: element.naturalWidth * scale, paintedHeight: element.naturalHeight * scale };
  });
  assert.ok(geometry.left >= -1 && geometry.right <= (await page.viewportSize()).width + 1,
    `${label}: taxi photograph must fit horizontally.`);
  assert.deepEqual(geometry.crop, [], `${label}: ancestors must not clip the taxi or screen callout.`);
  assert.ok(geometry.paintedWidth <= geometry.width + 1 && geometry.paintedHeight <= geometry.height + 1,
    `${label}: object-fit must preserve the complete taxi and screen callout.`);
  assert.ok(geometry.fit !== 'fill' || Math.abs(geometry.width / geometry.height - geometry.intrinsicRatio) < 0.01,
    `${label}: preserve the photograph's intrinsic proportions.`);
  assert.deepEqual(geometry.occluded, [], `${label}: taxi and screen callout must not be covered.`);
  // Compare the declared responsive slot against the actual rendered photo,
  // rather than requiring a specific cached srcset candidate after resize.
  const slot = await image.evaluate(element => {
    const candidates = (element.getAttribute('sizes') || '').split(',').map(part => part.trim());
    let length = '';
    for (const candidate of candidates) {
      const conditional = candidate.match(/^(\(max-width: \d+px\))\s+(.+)$/);
      if (!conditional || matchMedia(conditional[1]).matches) {
        length = conditional ? conditional[2] : candidate;
        break;
      }
    }
    if (!length || !CSS.supports('width', length)) return null;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:0;padding:0;border:0;';
    probe.style.width = length;
    document.body.appendChild(probe);
    try {
      return { declared: probe.getBoundingClientRect().width,
        painted: element.getBoundingClientRect().width,
        scrollbar: Math.max(0, innerWidth - document.documentElement.clientWidth) };
    } finally { probe.remove(); }
  });
  assert.ok(slot, `${label}: sizes must declare a valid viewport slot.`);
  const candidateWidths = (await image.getAttribute('srcset') || '').split(',')
    .map(candidate => Number(candidate.trim().match(/(\d+)w$/)?.[1]));
  assert.ok(candidateWidths.length > 1 &&
    candidateWidths.every(width => Number.isFinite(width) && width >= 256),
    `${label}: hero srcset must exclude thumbnail candidates.`);
  assert.ok(Math.abs(slot.declared - slot.painted) <= 8 + slot.scrollbar,
    `${label}: declared slot ${slot.declared}px differs from image width ${slot.painted}px.`);
  return source;
}

async function assertLabGeometry(page, label) {
  const failures = await page.locator('#calculadora').evaluate(section => {
    const layout = section.lastElementChild;
    const controls = layout.firstElementChild;
    const result = layout.lastElementChild;
    const edge = section.getBoundingClientRect();
    const failures = [];
    for (const [name, element] of Object.entries({ layout, controls,
      rangeNote: controls.lastElementChild, result })) {
      const rect = element.getBoundingClientRect();
      if (rect.left < edge.left - 1 || rect.right > edge.right + 1
        || rect.left < -1 || rect.right > innerWidth + 1
        || element.scrollWidth > element.clientWidth + 1) {
        failures.push(`${name}: box ${rect.left.toFixed(2)}..${rect.right.toFixed(2)}, `
          + `section ${edge.left.toFixed(2)}..${edge.right.toFixed(2)}, `
          + `content ${element.scrollWidth}px of ${element.clientWidth}px`);
      }
    }
    const breakdown = result.querySelector('output').nextElementSibling;
    for (const row of breakdown.children) {
      const label = row.firstElementChild.getBoundingClientRect();
      const price = row.lastElementChild.getBoundingClientRect();
      if (price.left < label.right - 1 && price.top < label.bottom - 1) {
        failures.push('breakdown: a price overlaps its descriptive label');
      }
    }
    // Inspect painted text fragments, not only their parent boxes: an ancestor
    // with overflow:clip can otherwise conceal an over-wide grid or price.
    for (const element of section.querySelectorAll('h2,h3,p,label,small,span,strong,output,dt,dd,a')) {
      if (!element.getClientRects().length) continue;
      const own = element.getBoundingClientRect();
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width < 1) continue;
          if (rect.left < edge.left - 1 || rect.right > edge.right + 1
            || rect.left < own.left - 1 || rect.right > own.right + 1
            || rect.left < -1 || rect.right > innerWidth + 1) {
            failures.push(`text ${node.textContent.trim().slice(0, 55)}: `
              + `${rect.left.toFixed(2)}..${rect.right.toFixed(2)} outside its row or section`);
          }
        }
      }
    }
    return failures;
  });
  assert.deepEqual(failures, [], `${label}: laboratory containers and painted text must fit without clipping.`);
}

async function main() {
  const base = localUrl(process.env.DRIVER_LANDING_BASE_URL);
  const screenshots = screenshotDirectory();
  const signupExpected = process.env.DRIVER_LANDING_EXPECT_SIGNUP === 'true';
  const browser = await chromium().launch({ headless: true });
  const remote = [];
  const api = [];
  const errors = [];
  const failedRequests = [];
  const workers = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    await guardContext(context, base, { remote, api, workers });
    const amountSelector = 'output[for="driver-lab-ads driver-lab-sales driver-lab-referrals"]';
    await installAmountFeedbackProbe(context, amountSelector);
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    recordErrors(page, errors, failedRequests, 'main-responsive');

    await check('Guest driver root responds 200 without login redirect', async () => {
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.ok(response);
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/');
      await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
      assert.ok((await page.getByRole('heading', { level: 1 }).innerText()).trim());
      assert.equal(await page.locator('html').getAttribute('lang'), 'es-DO');
      assert.ok((await page.title()).trim());
    });

    await check('Optional cookies can be rejected', async () => {
      const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
      await reject.waitFor({ state: 'visible' });
      await reject.click();
      await reject.waitFor({ state: 'hidden' });
      const close = page.getByRole('button', { name: 'Cerrar', exact: true });
      if (await close.isVisible()) await close.click();
      assert.equal(await page.locator('main').evaluate(element => document.activeElement === element), true,
        'First cookie decision must return focus to content without jumping to footer.');
      assert.ok(await page.evaluate(() => scrollY < innerHeight), 'Initial decision must not jump to footer.');
    });

    await check('Public driver cookie settings stay in flow and remain keyboard accessible', async () => {
      await assertInlineCookieSettings(page, 'Driver');
    });

    await check('Driver login and calculator CTA placements respect real analytics consent', async () => {
      await page.evaluate(() => {
        window.__driverCtaEvents = [];
        window.umami = { track: callback => window.__driverCtaEvents.push(callback({
          url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
        })) };
      });
      const events = () => page.evaluate(() => window.__driverCtaEvents.filter(event => event.name === 'cta_clicked'));
      const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
      const links = [
        ['header', page.locator('header a[href="/driver/login"]')],
        ['final', page.locator('section[aria-labelledby="closing-title"] a[href="/driver/login"]')],
        ['footer', page.locator('footer a[href="/driver/login"]')],
      ];
      const activate = async (link, keyboard) => {
        assert.equal(await link.count(), 1);
        assert.equal(await link.getAttribute('href'), '/driver/login');
        // Observe the native React click handler but do not enter private routes.
        await link.evaluate(element => element.addEventListener('click', event => event.preventDefault(), { once: true }));
        if (keyboard) {
          await link.focus();
          await link.press('Enter');
        } else await link.click();
        assert.equal(new URL(page.url()).pathname, '/');
      };
      const calculatorLinks = [
        ['header', page.locator('header a[href="#calculadora"]:visible')],
        ['hero', page.locator('section[aria-labelledby="hero-title"] a[href="#calculadora"]')],
        ['benefits', page.locator('section[aria-labelledby="benefits-title"] a[href="#calculadora"]')],
      ];
      const activateCalculator = async (link, keyboard) => {
        assert.equal(await link.count(), 1);
        assert.equal(await link.getAttribute('href'), '#calculadora');
        if (keyboard) {
          await link.focus();
          await link.press('Enter');
        } else await link.click();
        await page.waitForURL(url => url.hash === '#calculadora');
        assert.equal(new URL(page.url()).pathname, '/');
      };
      const activateMobileCalculator = async () => {
        const viewport = page.viewportSize();
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          const menu = page.locator('header details');
          await menu.locator('summary').press('Enter');
          assert.equal(await menu.evaluate(element => element.open), true);
          await activateCalculator(menu.locator('a[href="#calculadora"]'), true);
          assert.equal(await menu.evaluate(element => element.open), false);
        } finally {
          await page.setViewportSize(viewport);
        }
      };
      for (const [, link] of links) await activate(link, true);
      for (const [, link] of calculatorLinks) await activateCalculator(link, true);
      await activateMobileCalculator();
      assert.deepEqual(await events(), []);
      await settings.click();
      await page.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
      for (const [placement, link] of links) {
        const before = (await events()).length;
        await activate(link, true);
        const observed = await events();
        assert.equal(observed.length, before + 1);
        assert.deepEqual(observed.at(-1), {
          url: '/', referrer: '', title: '', name: 'cta_clicked',
          data: { role: 'driver', destination: 'driver_login', placement },
        });
      }
      const assertCalculatorEvent = async (placement, action) => {
        const before = (await events()).length;
        await action();
        const observed = await events();
        assert.equal(observed.length, before + 1, 'Each calculator CTA emits one event');
        assert.deepEqual(observed.at(-1), {
          url: '/', referrer: '', title: '', name: 'cta_clicked',
          data: { role: 'driver', destination: 'driver_lab', placement },
        });
      };
      for (const [placement, link] of calculatorLinks) {
        await assertCalculatorEvent(placement, () => activateCalculator(link, true));
      }
      await assertCalculatorEvent('header', activateMobileCalculator);
      await settings.click();
      const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
      await reject.click();
      await reject.waitFor({ state: 'hidden' });
      for (const [, link] of links) await activate(link, false);
      for (const [, link] of calculatorLinks) await activateCalculator(link, false);
      await activateMobileCalculator();
      assert.equal((await events()).length, 7, 'All login and calculator placements remain silent after revocation');
      await page.evaluate(() => { delete window.umami; document.activeElement?.blur(); window.scrollTo(0, 0); });
    });

    await check('Driver primary actions share the TAD ink and yellow interaction palette', async () => {
      const finalHref = signupExpected ? '/register' : '#como-participar';
      await assertPrimaryActionPalette(page, [
        page.locator('section[aria-labelledby="hero-title"] a[href="#calculadora"]'),
        page.locator('section[aria-labelledby="benefits-title"] a[href="#calculadora"]'),
        page.locator('#calculadora a[href="' + finalHref + '"]'),
        page.locator('section[aria-labelledby="closing-title"] a[href="' + finalHref + '"]'),
      ]);
      await page.evaluate(() => scrollTo(0, 0));
    });

    await check('Driver participation CTA events match actual destinations and analytics consent', async () => {
      await page.evaluate(() => {
        window.__driverParticipationEvents = [];
        window.umami = { track: callback => window.__driverParticipationEvents.push(callback({
          url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
        })) };
      });
      const events = () => page.evaluate(() => window.__driverParticipationEvents.filter(event => event.name === 'cta_clicked'));
      const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
      const heroHref = signupExpected ? '/register' : '#condiciones';
      const finalHref = signupExpected ? '/register' : '#como-participar';
      const links = [
        ['header', '#como-participar', page.locator('header a[href="#como-participar"]:visible')],
        ['hero', heroHref, page.locator('section[aria-labelledby="hero-title"] a[href="' + heroHref + '"]')],
        ['simulator_result', finalHref, page.locator('#calculadora a[href="' + finalHref + '"]')],
        ['process', '#condiciones', page.locator('#como-participar a[href="#condiciones"]')],
        ['final', finalHref, page.locator('section[aria-labelledby="closing-title"] a[href="' + finalHref + '"]')],
      ];
      const activate = async (href, link, keyboard) => {
        assert.equal(await link.count(), 1);
        assert.equal(await link.getAttribute('href'), href);
        if (href === '/register') {
          // Verify the click only; never enter or submit a registration flow.
          await link.evaluate(element => element.addEventListener('click', event => event.preventDefault(), { once: true }));
        }
        if (keyboard) await link.press('Enter');
        else await link.click();
        if (href.startsWith('#')) await page.waitForURL(url => url.hash === href);
        assert.equal(new URL(page.url()).pathname, '/');
      };
      const mobile = async () => {
        const viewport = page.viewportSize();
        try {
          await page.setViewportSize({ width: 390, height: 844 });
          const menu = page.locator('header details');
          await menu.locator('summary').press('Enter');
          assert.equal(await menu.evaluate(element => element.open), true);
          await activate('#como-participar', menu.locator('a[href="#como-participar"]'), true);
          assert.equal(await menu.evaluate(element => element.open), false);
        } finally {
          await page.setViewportSize(viewport);
        }
      };
      for (const [, href, link] of links) await activate(href, link, true);
      await mobile();
      assert.deepEqual(await events(), []);
      await settings.click();
      await page.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
      assert.deepEqual(await events(), [], 'Consent alone is not a participation click');
      const destinations = { '#como-participar': 'driver_participation', '#condiciones': 'driver_conditions', '/register': 'driver_signup' };
      const assertEvent = async (placement, href, action) => {
        const before = (await events()).length;
        await action();
        const observed = await events();
        assert.equal(observed.length, before + 1);
        assert.deepEqual(observed.at(-1), {
          url: '/', referrer: '', title: '', name: 'cta_clicked',
          data: { role: 'driver', destination: destinations[href], placement },
        });
      };
      for (const [placement, href, link] of links) {
        await assertEvent(placement, href, () => activate(href, link, true));
      }
      await assertEvent('header', '#como-participar', mobile);
      await settings.click();
      const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
      await reject.click();
      await reject.waitFor({ state: 'hidden' });
      for (const [, href, link] of links) await activate(href, link, false);
      await mobile();
      assert.equal((await events()).length, 6, 'All participation links, including calculator result, remain silent after revocation');
      await page.evaluate(() => { delete window.umami; document.activeElement?.blur(); window.scrollTo(0, 0); });
    });

    await check('Driver earnings demo records one consented voluntary change without financial values', async () => {
      await page.evaluate(() => {
        window.__driverDemoEvents = [];
        window.umami = { track: callback => window.__driverDemoEvents.push(callback({
          url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
        })) };
      });
      const events = () => page.evaluate(() => window.__driverDemoEvents.filter(event => event.name === 'earnings_demo_used' || event.name === 'simulator_engaged'));
      const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
      const ads = page.locator('#driver-lab-ads');
      const sales = page.locator('#driver-lab-sales');
      const referrals = page.locator('#driver-lab-referrals');
      const total = page.locator(amountSelector);
      assert.deepEqual(await events(), []);
      await ads.focus();
      assert.deepEqual(await events(), [], 'Focus is not usage');
      await ads.press('Home');
      assert.equal(await ads.inputValue(), '0');
      assert.deepEqual(await events(), [], 'Actual changes before opt-in stay silent');
      await settings.click();
      await page.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
      assert.deepEqual(await events(), [], 'Consent does not replay earlier interactions');
      await ads.press('ArrowLeft');
      assert.equal(await ads.inputValue(), '0');
      assert.deepEqual(await events(), [], 'Unchanged boundary is not usage');
      await page.evaluate(() => { window.__readyDriverUmami = window.umami; delete window.umami; });
      await ads.press('ArrowRight');
      assert.equal(await ads.inputValue(), '1');
      assert.deepEqual(await events(), [], 'Unavailable SDK must not consume either engagement event');
      await page.evaluate(() => { window.umami = window.__readyDriverUmami; delete window.__readyDriverUmami; });
      assert.deepEqual(await events(), [], 'SDK readiness alone does not replay past changes');
      await sales.press('ArrowRight');
      assert.equal(await sales.inputValue(), '2');
      assert.equal(monetaryAmount(await total.innerText()), 2000);
      assert.deepEqual(await events(), [{
        url: '/', referrer: '', title: '', name: 'earnings_demo_used', data: { role: 'driver' },
      }, {
        url: '/', referrer: '', title: '', name: 'simulator_engaged', data: { role: 'driver' },
      }]);
      await referrals.press('ArrowRight');
      await ads.press('ArrowRight');
      await ads.press('ArrowRight');
      await ads.press('Tab');
      assert.equal((await events()).length, 2, 'Subsequent changes and blur do not duplicate either engagement event');
      await settings.click();
      const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
      await reject.click();
      await reject.waitFor({ state: 'hidden' });
      await setRangeWithKeyboard(ads, 8);
      await setRangeWithKeyboard(sales, 1);
      await setRangeWithKeyboard(referrals, 1);
      assert.equal(monetaryAmount(await total.innerText()), 5000);
      assert.equal((await events()).length, 2, 'Revoked consent remains silent and defaults restored');
      await page.evaluate(() => { delete window.umami; document.activeElement?.blur(); window.scrollTo(0, 0); });
    });

    await check('Approved taxi image loads publicly, decodes and preserves its complete photograph', async () => {
      const image = await assertHeroImage(page, base, 'Driver desktop');
      assert.notEqual(image.loading, 'lazy', 'The hero must load eagerly.');
      assert.equal(image.preloaded, true, 'next/image must preload the priority hero image.');
      const response = await page.request.get(image.currentSrc);
      assert.equal(response.status(), 200, 'A guest must be able to fetch the emitted hero asset.');
      assert.match(response.headers()['content-type'], /^image\//);
      await page.evaluate(() => scrollTo(0, 0));
    });

    await check('Participation, conditions, FAQ and legal links are discoverable', async () => {
      for (const id of ['como-participar', 'condiciones', 'preguntas']) {
        assert.equal(await page.locator(`#${id}`).count(), 1);
      }
      assert.equal(await page.locator('header').getByRole('link', { name: 'Ingresar', exact: true })
        .getAttribute('href'), '/driver/login');
      const participation = new URL(await page.locator('header a[href="#como-participar"]:visible').first()
        .getAttribute('href'), base);
      assert.equal(participation.origin, base.origin);
      assert.equal(participation.pathname, '/');
      assert.equal(participation.hash, '#como-participar');
      for (const pathname of ['/politica-de-cookies', '/politica-de-privacidad', '/terminos-de-servicio', '/aviso-legal']) {
        assert.ok(await page.locator(`a[href="${pathname}"]`).count(), `Missing legal link ${pathname}`);
      }
      assert.equal(await page.locator('a[href="/register"]').count(), signupExpected ? 3 : 0,
        'Signup CTA exposure must match the explicitly expected build mode.');
      const hero = page.locator('section[aria-labelledby="hero-title"]');
      assert.equal(await hero.getByRole('link', { name: 'Solicitar registro', exact: true }).count(), signupExpected ? 1 : 0);
      const heroNote = hero.locator('#driver-hero-participation-note');
      assert.equal(await heroNote.count(), 1);
      assert.equal(await heroNote.isVisible(), true);
      assert.match(await heroNote.innerText(), /sujetas a revisión, disponibilidad y condiciones/);
      const heroParticipation = hero.getByRole('link', {
        name: signupExpected ? 'Solicitar registro' : 'Ver las condiciones', exact: true,
      });
      assert.equal(await heroParticipation.getAttribute('aria-describedby'), 'driver-hero-participation-note');
      if (signupExpected) {
        assert.doesNotMatch(await heroNote.innerText(), /Registro público no disponible/);
      } else {
        assert.match(await heroNote.innerText(), /^Registro público no disponible\./);
      }
      const closing = page.locator('section[aria-labelledby="closing-title"]');
      const closingLogin = closing.getByRole('link', { name: 'Ya tengo cuenta', exact: true });
      assert.equal(await closingLogin.getAttribute('href'), '/driver/login');
      assert.equal(await closingLogin.isVisible(), true);
      assert.ok((await closingLogin.boundingBox()).height >= 44);
      const closingCopy = await closing.innerText();
      if (signupExpected) {
        assert.match(closingCopy, /La participación requiere aprobación/);
        assert.doesNotMatch(closingCopy, /El registro público no está disponible/);
      } else {
        assert.match(closingCopy, /El registro público no está disponible en este momento/);
        assert.match(closingCopy, /Si ya tienes cuenta, accede a tu portal de conductor/);
      }
      const calculator = page.locator('#calculadora');
      assert.equal(await calculator.getByRole('link', { name: signupExpected ? 'Solicitar evaluación' : 'Entender cómo participar', exact: true }).getAttribute('href'), signupExpected ? '/register' : '#como-participar');
      if (signupExpected) {
        assert.equal(await hero.getByRole('link', { name: 'Solicitar registro', exact: true }).getAttribute('href'), '/register');
        assert.equal(await closing.getByRole('link', { name: 'Solicitar registro', exact: true }).getAttribute('href'), '/register');
      } else {
        assert.equal(await hero.getByRole('link', { name: 'Ver las condiciones', exact: true }).getAttribute('href'), '#condiciones');
        assert.equal(await closing.getByRole('link', { name: 'Conoce cómo participar', exact: true }).getAttribute('href'), '#como-participar');
      }
    });

    await check('Driver opportunity choices update accessible content with keyboard, keep one active option and restore', async () => {
      const hero = page.locator('section[aria-labelledby="hero-title"]');
      const choices = hero.locator('ul[aria-label="Explora las tres oportunidades para conductores"] button');
      assert.equal(await choices.count(), 3);
      assert.equal(await choices.locator('svg[aria-hidden="true"]').count(), 3);
      const glyphs = await choices.locator('svg').evaluateAll(icons => icons.map(icon =>
        icon.getAttribute('class')));
      assert.equal(new Set(glyphs).size, 3, 'Each opportunity must have a distinct pictogram.');
      for (const label of ['Pantalla', 'Ventas', 'Referidos']) {
        assert.equal(await hero.getByRole('button', { name: label, exact: true }).count(), 1);
      }
      assert.equal(await hero.getByRole('heading', { name: 'Tres formas de participar' }).isVisible(), true);
      assert.match(await hero.locator('figcaption').innerText(), /detrás del reposacabezas del copiloto/);
      const summaries = new Set();
      for (const index of [0, 1, 2]) {
        const button = choices.nth(index);
        await button.focus();
        await button.press('Enter');
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(await hero.locator('ul[aria-label="Explora las tres oportunidades para conductores"] button[aria-pressed="true"]').count(), 1);
        assert.equal(await button.getAttribute('aria-controls'), 'driver-channel-summary');
        const summary = hero.locator('#driver-channel-summary');
        assert.equal(await summary.getAttribute('role'), 'status');
        assert.equal(await summary.getAttribute('aria-live'), 'polite');
        const text = (await summary.innerText()).trim();
        assert.match(text, [ /^Pantalla:/, /^Ventas:/, /^Referidos:/ ][index]);
        summaries.add(text);
        const channel = ['screen', 'sales', 'referrals'][index];
        const journey = hero.locator('ol[data-channel="' + channel + '"]');
        assert.deepEqual(await journey.locator('li > span:last-child').allTextContents(), [
          ['Pantalla en el taxi', 'Campañas elegibles', 'Actividad validada'],
          ['Contactas una marca', 'Venta aprobada', 'Comisión validada'],
          ['Invitas a un taxista', 'Conductor activado', 'Bono validado'],
        ][index]);
        assert.equal(await journey.locator('li > span[aria-hidden="true"] svg').count(), 3);
        const connectors = await journey.locator('li').evaluateAll(steps => steps.map(step => {
          const style = getComputedStyle(step, '::after');
          return { content: style.content, pointerEvents: style.pointerEvents };
        }));
        assert.deepEqual(connectors.slice(0, 2), [
          { content: '""', pointerEvents: 'none' },
          { content: '""', pointerEvents: 'none' },
        ]);
        assert.equal(connectors[2].content, 'none');
        assert.deepEqual(await journey.locator('li').evaluateAll(
          elements => elements.map(el => getComputedStyle(el).animationName)), ['none', 'none', 'none']);
        assert.ok(text.length > 40);
        assert.ok((await button.evaluate(element => element.getBoundingClientRect().height)) >= 44);
      }
      assert.equal(summaries.size, 3, 'Each opportunity needs distinct accessible explanatory content.');
      await choices.first().click();
      assert.match(await hero.locator('#driver-channel-summary').innerText(), /^Pantalla:/);
    });

    await check('Driver opportunity changes emit only consented bounded story events', async () => {
      await page.evaluate(() => {
        window.__driverStoryEvents = [];
        window.umami = { track: callback => window.__driverStoryEvents.push(callback({
          url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
        })) };
      });
      const events = () => page.evaluate(() => window.__driverStoryEvents.filter(event => event.name === 'story_step_viewed'));
      const hero = page.locator('section[aria-labelledby="hero-title"]');
      const choices = hero.locator('ul[aria-label="Explora las tres oportunidades para conductores"] button');
      const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
      const select = async (index, keyboard = true) => {
        const button = choices.nth(index);
        if (keyboard) await button.press('Enter');
        else await button.click();
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(await hero.locator('ul[aria-label="Explora las tres oportunidades para conductores"] button[aria-pressed="true"]').count(), 1);
      };
      assert.deepEqual(await events(), []);
      await select(1);
      await select(0);
      assert.deepEqual(await events(), [], 'Actual changes without opt-in must remain silent');
      await settings.click();
      await page.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
      assert.deepEqual(await events(), [], 'Consent does not replay denied changes');
      await select(0);
      assert.deepEqual(await events(), [], 'Repeated selection of the current chapter is not a view');
      for (const [index, step] of [[1, 'sales'], [2, 'referrals'], [0, 'screen'], [1, 'sales']]) {
        const before = (await events()).length;
        await select(index);
        const observed = await events();
        assert.equal(observed.length, before + 1, 'Each changed chapter emits one event');
        assert.deepEqual(observed.at(-1), {
          url: '/', referrer: '', title: '', name: 'story_step_viewed',
          data: { role: 'driver', step },
        });
        await select(index, false);
        assert.equal((await events()).length, observed.length, 'Mouse on active chapter must not duplicate');
      }
      await settings.click();
      const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
      await reject.click();
      await reject.waitFor({ state: 'hidden' });
      await select(2, false);
      await select(0);
      assert.equal((await events()).length, 4, 'Revoked consent stays silent; default chapter restored');
      assert.match(await hero.locator('#driver-channel-summary').innerText(), /^Pantalla:/);
      await page.evaluate(() => { delete window.umami; document.activeElement?.blur(); window.scrollTo(0, 0); });
    });

    await check('Driver benefit chapters remain readable and lead into the existing calculator', async () => {
      const benefits = page.locator('section[aria-labelledby="benefits-title"]');
      const chapters = benefits.locator('[data-driver-benefit-chapter]');
      assert.equal(await chapters.count(), 3);
      assert.deepEqual(await chapters.locator('h3').allTextContents(), [
        'La publicidad viaja contigo',
        'Tres formas de generar ingresos',
        'Simula antes de participar',
      ]);
      assert.match(await chapters.nth(0).locator('p').innerText(), /detrás del reposacabezas del copiloto/);
      assert.match(await chapters.nth(1).locator('p').innerText(), /campañas elegibles, comisiones por ventas aprobadas y bonos por referidos activados/);
      assert.match(await chapters.nth(2).locator('p').innerText(), /no garantiza ganancias ni aprobación/);
      for (const card of await chapters.all()) {
        assert.equal(await card.isVisible(), true);
        assert.equal(await card.evaluate(el => getComputedStyle(el).animationName), 'none');
        const accent = await card.evaluate(el => {
          const style = getComputedStyle(el, '::before');
          return { animation: style.animationName, transform: style.transform, width: style.width };
        });
        assert.deepEqual(accent, { animation: 'none', transform: 'none', width: '64px' });

      }
      const next = benefits.getByRole('link', { name: 'Simula tus ingresos', exact: true });
      assert.equal(await next.getAttribute('href'), '#calculadora');
      assert.equal(await page.locator('#calculadora').count(), 1);
      await next.click();
      assert.equal(new URL(page.url()).hash, '#calculadora');
    });

    await check('Three earning streams match independent fixtures through actual keyboard controls', async () => {
      const lab = page.locator('#calculadora');
      assert.equal(await lab.count(), 1);
      const ads = lab.getByRole('slider', { name: /publicidad en mi pantalla/i });
      const sales = lab.getByRole('slider', { name: /venta de publicidad/i });
      const referrals = lab.getByRole('slider', { name: /referir conductores/i });
      const total = lab.locator('output[for="driver-lab-ads driver-lab-sales driver-lab-referrals"]');
      assert.equal(await total.count(), 1, 'Use the rendered HTML for attribute, not React htmlFor.');
      assert.equal(await ads.getAttribute('max'), '15');
      assert.equal(await sales.getAttribute('max'), '100');
      assert.equal(await referrals.getAttribute('max'), '100');
      const semantics = [
        [ads, 'ads', 'campaña elegible', 'campañas elegibles', 'Campañas elegibles · hasta 15 simultáneas'],
        [sales, 'sales', 'venta aprobada', 'ventas aprobadas', 'Ventas aprobadas · hasta 100 en este simulador'],
        [referrals, 'referrals', 'referido activado', 'referidos activados', 'Referidos activados · bono único · hasta 100 simulados'],
      ];
      for (const [slider, id, , , description] of semantics) {
        const expectedIds = ['driver-lab-' + id + '-help'];
        if (id !== 'ads') expectedIds.push('driver-lab-range-note');
        assert.equal(await slider.getAttribute('aria-describedby'), expectedIds.join(' '));
        for (const ref of expectedIds) assert.equal(await page.locator('#' + ref).count(), 1);
        assert.equal(await page.locator('#' + expectedIds[0]).innerText(), description);
      }
      assert.match(await page.locator('#driver-lab-range-note').innerText(), /no define condiciones ni posibles límites contractuales/);
      assert.equal(await lab.getByRole('status', { name: 'Ejemplo combinado: un mes de anuncios y bonos por eventos', exact: true }).count(), 1);
      assert.equal(await total.getAttribute('aria-describedby'), 'driver-lab-result-notice');

      // The range announces its own value; only the combined amount should
      // remain a live output. Inspect Chromium's computed AX properties.
      const ax = await page.context().newCDPSession(page);
      try {
        const { root } = await ax.send('DOM.getDocument');
        for (const [id, live] of [
          ['driver-lab-ads', false],
          ['driver-lab-sales', false],
          ['driver-lab-referrals', false],
          ['driver-lab-ads driver-lab-sales driver-lab-referrals', true],
        ]) {
          const selector = 'output[for="' + id + '"]';
          const output = lab.locator(selector);
          assert.equal(await output.count(), 1);
          assert.equal(await output.getAttribute('aria-live'), live ? null : 'off');
          const { nodeId } = await ax.send('DOM.querySelector', {
            nodeId: root.nodeId, selector: '#calculadora ' + selector,
          });
          assert.ok(nodeId, 'Expected output in DOM: ' + id);
          const { node } = await ax.send('DOM.describeNode', { nodeId });
          const { nodes } = await ax.send('Accessibility.getPartialAXTree', {
            nodeId, fetchRelatives: false,
          });
          const status = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
          assert.ok(status && !status.ignored, 'Output remains accessible: ' + id);
          assert.equal(status.role.value, 'status');
          const computedLive = status.properties?.find(property => property.name === 'live')?.value?.value;
          if (live) assert.equal(computedLive, 'polite');
          else assert.ok(computedLive === undefined || computedLive === 'off',
            'Individual value must not be a live announcement: ' + id);
        }
      } finally {
        await ax.detach();
      }
      assert.match(await page.locator('#driver-lab-result-notice').innerText(), /No representa una nómina, balance, ingreso neto o pago prometido/);
      const read = async locator => monetaryAmount(await locator.innerText());
      assert.equal(await read(total), 5000); // 8 monthly ads + one sale + one referral.
      const monthlyExample = lab.locator('p').filter({ hasText: /^Mensual por anuncios:/ });
      const eventExample = lab.locator('p').filter({ hasText: /^Bonos por eventos:/ });
      const examplePalette = locator => locator.evaluate(el => {
        const style = getComputedStyle(el);
        return { background: style.backgroundColor, border: style.borderLeftColor,
          borderWidth: style.borderLeftWidth };
      });
      assert.deepEqual(await examplePalette(monthlyExample),
        { background: 'rgb(23, 23, 23)', border: 'rgb(255, 212, 0)', borderWidth: '3px' });
      assert.deepEqual(await examplePalette(eventExample),
        { background: 'rgb(23, 23, 23)', border: 'rgb(163, 163, 163)', borderWidth: '3px' });
      // Hand-derived values: keep the oracle independent of the application helper.
      const fixtures = [
        { ads: 0, sales: 0, referrals: 0, monthly: 0, events: 0, total: 0 },
        { ads: 2, sales: 0, referrals: 0, monthly: 1000, events: 0, total: 1000 },
        { ads: 0, sales: 2, referrals: 0, monthly: 0, events: 1000, total: 1000 },
        { ads: 0, sales: 0, referrals: 3, monthly: 0, events: 1500, total: 1500 },
        { ads: 15, sales: 2, referrals: 3, monthly: 7500, events: 2500, total: 10000 },
        { ads: 15, sales: 100, referrals: 100, monthly: 7500, events: 100000, total: 107500 },
      ];
      for (const fixture of fixtures) {
        await setRangeWithKeyboard(ads, fixture.ads);
        await setRangeWithKeyboard(sales, fixture.sales);
        await setRangeWithKeyboard(referrals, fixture.referrals);
        assert.equal(await read(total), fixture.total, JSON.stringify(fixture));
        assert.equal(await read(lab.locator('p').filter({ hasText: /^Mensual por anuncios:/ })), fixture.monthly);
        assert.equal(await read(lab.locator('p').filter({ hasText: /^Bonos por eventos:/ })), fixture.events);
        for (const [id, value] of [['ads', fixture.ads], ['sales', fixture.sales], ['referrals', fixture.referrals]]) {
          assert.equal(await lab.locator(`output[for="driver-lab-${id}"]`).innerText(), String(value));
        }
        for (const [slider, id, singular, plural] of semantics) {
          const value = fixture[id];
          assert.equal(await slider.getAttribute('aria-valuetext'), value + ' ' + (value === 1 ? singular : plural));
        }
        assert.equal(await lab.locator('[data-active="true"]').count(), fixture.ads);
        assert.equal(await lab.locator('[data-active]').count(), 15);
      }
      await setRangeWithKeyboard(ads, 15);
      await ads.press('ArrowRight');
      assert.equal(await ads.inputValue(), '15', 'Keyboard may not exceed the absolute 15-ad cap.');
      await setRangeWithKeyboard(ads, 0);
      await ads.press('ArrowLeft');
      assert.equal(await ads.inputValue(), '0');
      await ads.press('Tab');
      assert.equal(await sales.evaluate(element => element === document.activeElement), true,
        'Natural keyboard order must move from ads to sales.');
      await setRangeWithKeyboard(ads, 8);
      await setRangeWithKeyboard(sales, 1);
      await setRangeWithKeyboard(referrals, 1);
      assert.equal(await read(total), 5000, 'Restore the initial illustrative scenario for visual inspection.');
      for (const [slider, id, singular, plural] of semantics) {
        const value = id === 'ads' ? 8 : 1;
        assert.equal(await slider.getAttribute('aria-valuetext'), value + ' ' + (value === 1 ? singular : plural));
      }
      assert.match(await lab.innerText(), /no recurrentes|no se repiten mensualmente/i);
      assert.deepEqual(api, []);
    });

    await check('Participation anchor and native FAQ are operable by keyboard', async () => {
      const participation = page.locator('header a[href="#como-participar"]:visible').first();
      await participation.focus();
      await participation.press('Enter');
      assert.equal(new URL(page.url()).hash, '#como-participar');
      const conditions = page.locator('#condiciones aside[aria-labelledby="conditions-title"]');
      const legal = conditions.getByRole('link', { name: 'Consultar aviso legal', exact: true });
      assert.equal(await legal.getAttribute('href'), '/aviso-legal');
      const original = page.viewportSize();
      try {
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await legal.focus();
          const palette = await legal.evaluate(element => {
            const style = getComputedStyle(element);
            const card = element.closest('aside');
            const bounds = element.getBoundingClientRect();
            return { background: getComputedStyle(card).backgroundColor,
              color: style.color, focus: style.outlineColor,
              focusWidth: parseFloat(style.outlineWidth),
              focusStyle: style.outlineStyle, focused: element.matches(':focus-visible'),
              underline: style.textDecorationLine,
              fits: bounds.left >= 0 && bounds.right <= innerWidth + 1 };
          });
          assert.equal(palette.background, 'rgb(255, 212, 0)');
          assert.equal(palette.color, 'rgb(23, 23, 23)');
          assert.equal(palette.focus, 'rgb(23, 23, 23)');
          assert.ok(palette.focused && palette.focusWidth >= 3 && palette.focusStyle === 'solid');
          assert.ok(palette.underline.includes('underline') && palette.fits);
          assert.ok((await legal.boundingBox()).height >= 44);
        }
      } finally {
        if (original) await page.setViewportSize(original);
      }
      const summary = page.locator('#preguntas summary').first();
      await summary.focus();
      assert.equal(await summary.evaluate(element => element === document.activeElement), true);
      const before = await summary.evaluate(element => element.parentElement.open);
      await summary.press('Enter');
      assert.equal(await summary.evaluate(element => element.parentElement.open), !before);
      await summary.press('Enter');
      assert.equal(await summary.evaluate(element => element.parentElement.open), before);
    });

    await check('Driver editorial reading scale remains readable across narrow and wide screens', async () => {
      await assertEditorialReadingScale(page, [
        '[data-driver-benefit-chapter] p',
        '#preguntas details > p',
      ], 'Driver');
    });

    await check('Driver mobile result returns to the same example and explains the available next step', async () => {
      const original = page.viewportSize();
      const lab = page.locator('#calculadora');
      const adjust = lab.locator('a[href="#driver-lab-ads"]');
      const next = lab.locator('a[aria-describedby="driver-lab-next-hint"]');
      assert.equal(await next.getAttribute('href'), signupExpected ? '/register' : '#como-participar');
      const hint = await lab.locator('#driver-lab-next-hint').innerText();
      assert.match(hint, signupExpected ? /sujeta a revisión y aprobación/ : /Registro público no disponible/);
      try {
        await page.setViewportSize({ width: 1440, height: 844 });
        assert.equal(await adjust.isVisible(), false);
        for (const width of [320, 390, 768]) {
          await page.setViewportSize({ width, height: 844 });
          const snapshot = () => lab.locator('input[type=range], output').evaluateAll(elements =>
            elements.map(el => el.tagName === 'INPUT' ? el.value : el.textContent));
          const before = await snapshot();
          assert.equal(await adjust.count(), 1);
          await adjust.scrollIntoViewIfNeeded();
          assert.ok((await adjust.boundingBox()).height >= 44);
          await adjust.press('Enter');
          await page.waitForURL(url => url.hash === '#driver-lab-ads');
          const target = lab.locator('#driver-lab-ads');
          await target.evaluate(el => {
            if (document.activeElement !== el) throw new Error('Native fragment must focus the first range');
          });
          assert.deepEqual(await snapshot(), before, 'Return link preserves the example');
          await assertNoHorizontalOverflow(page, 'Driver adjust example ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await page.evaluate(() => { document.activeElement?.blur(); history.replaceState(history.state, '', location.pathname + location.search); scrollTo(0, 0); });
      }
    });

    await check('Driver mobile sections menu opens by keyboard and navigates without private routes', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const menu = page.locator('header details');
      assert.equal(await menu.count(), 1, 'Expected one native mobile sections disclosure.');
      const summary = menu.locator('summary');
      await summary.focus();
      await summary.press('Enter');
      assert.equal(await menu.evaluate(element => element.open), true);
      const target = menu.locator('a[href="#calculadora"]');
      const beforeDismiss = new URL(page.url()).hash;
      await target.focus();
      await page.keyboard.press('Escape');
      assert.equal(await menu.evaluate(element => element.open), false,
        'Escape closes the mobile disclosure.');
      assert.equal(await summary.evaluate(element => document.activeElement === element), true,
        'Escape returns focus to Secciones.');
      assert.equal(new URL(page.url()).hash, beforeDismiss, 'Escape does not navigate.');
      await summary.press('Enter');
      assert.equal(await menu.evaluate(element => element.open), true,
        'The same disclosure reopens by keyboard after dismissal.');
      const height = await target.evaluate(element => element.getBoundingClientRect().height);
      assert.ok(height >= 44, 'Menu link must have a >=44px touch target.');
      await target.click();
      assert.equal(new URL(page.url()).hash, '#calculadora');
      assert.equal(await menu.evaluate(element => element.open), false);
      await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      await assertNoHorizontalOverflow(page, 'Driver after mobile menu navigation');
    });

    await check('Driver section links move keyboard focus to their named destination', async () => {
      const original = page.viewportSize();
      const cases = [
        ['#calculadora', '#driver-lab-ads'],
        ['#como-participar', 'a[href="#condiciones"]'],
        ['#condiciones', 'a[href="/aviso-legal"]'],
        ['#preguntas', 'summary'],
      ];
      try {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          const menu = page.locator('header details');
          for (const [hash, nextSelector] of cases) {
            let link;
            if (hash === '#condiciones') {
              link = page.locator('#como-participar a[href="#condiciones"]');
            } else if (width === 390) {
              const summary = menu.locator('summary');
              await summary.focus();
              if (!(await menu.evaluate(el => el.open))) await summary.press('Enter');
              link = menu.locator('a[href="' + hash + '"]');
            } else {
              link = page.locator('header a[href="' + hash + '"]:visible').first();
            }
            await link.focus();
            await link.press('Enter');
            assert.equal(new URL(page.url()).hash, hash);
            const target = page.locator(hash);
            const state = await target.evaluate(el => ({
              focused: document.activeElement === el,
              focusVisible: el.matches(':focus-visible'),
              tabIndex: el.tabIndex,
              outlineStyle: getComputedStyle(el).outlineStyle,
              outlineWidth: parseFloat(getComputedStyle(el).outlineWidth),
            }));
            assert.equal(state.tabIndex, -1);
            assert.ok(state.focused && state.focusVisible &&
              state.outlineStyle === 'solid' && state.outlineWidth >= 3,
              'Visible fragment focus at ' + width + ' ' + hash + ': ' + JSON.stringify(state));
            if (width === 390) assert.equal(await menu.evaluate(el => el.open), false);
            await page.keyboard.press('Tab');
            assert.equal(await target.locator(nextSelector).first().evaluate(el =>
              document.activeElement === el), true, 'Next keyboard stop in ' + hash);
            await assertNoHorizontalOverflow(page, 'Driver fragment focus ' + width + ' ' + hash);
          }
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      }
    });

    await check('Driver landing and complete taxi image fit all required widths', async () => {
      for (const width of DRIVER_VIEWPORT_WIDTHS) {
        await page.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
        await page.evaluate(() => { document.activeElement?.blur(); scrollTo(0, 0); });
        await assertNoHorizontalOverflow(page, `Driver ${width}px`);
        await assertDriverMobileHeader(page, `Driver ${width}px`);
        await assertLabGeometry(page, `Driver ${width}px`);
        await assertHeroImage(page, base, `Driver ${width}px`);
        await assertDriverNarrowHeroViewport(page, `Driver ${width}px`);
        const route = await page.locator('[data-driver-benefit-chapter]').first().evaluate(card => {
          const grid = card.parentElement;
          const paint = getComputedStyle(grid);
          const cards = Array.from(grid.children, element => element.getBoundingClientRect());
          return { background: paint.backgroundImage, size: paint.backgroundSize,
            gap: parseFloat(paint.gap), ordered: cards.every((rect, index) => !index ||
              rect.top > cards[index - 1].top || rect.left > cards[index - 1].left) };
        });
        assert.ok(route.ordered && route.gap > 0, 'Driver benefits retain readable sequence at ' + width);
        if (width <= 580 || width >= 801) {
          assert.match(route.background, /rgb\(255, 212, 0\)/, 'TAD route accent at ' + width);
          assert.match(route.size, width <= 580 ? /^2px / : / 2px$/, 'Route follows card direction at ' + width);
        } else {
          assert.equal(route.background, 'none', 'No misleading connector across wrapped tablet rows');
        }
        const processSteps = await page.locator('#como-participar ol > li').evaluateAll(items =>
          items.map(item => {
            const marker = item.firstElementChild;
            const rect = marker.getBoundingClientRect();
            const connector = getComputedStyle(item, '::before');
            return { top: rect.top, bottom: rect.bottom, center: rect.left + rect.width / 2,
              markerSize: rect.width, markerColor: getComputedStyle(marker).backgroundColor,
              markerText: getComputedStyle(marker).color, connector: connector.content,
              connectorWidth: parseFloat(connector.width), connectorLeft: parseFloat(connector.left),
              connectorTop: parseFloat(connector.top), connectorHeight: parseFloat(connector.height),
              itemLeft: item.getBoundingClientRect().left, connectorColor: connector.backgroundColor };
          }));
        assert.equal(processSteps.length, 3);
        for (const [index, step] of processSteps.entries()) {
          assert.equal(step.markerColor, 'rgb(255, 212, 0)');
          assert.equal(step.markerText, 'rgb(23, 23, 23)');
          assert.equal(step.markerSize, width <= 580 ? 36 : 42);
          if (index === 2) {
            assert.equal(step.connector, 'none', 'No connector after the final explanatory step');
          } else {
            const next = processSteps[index + 1];
            assert.equal(step.connectorWidth, 2);
            assert.equal(step.connectorColor, 'rgb(255, 212, 0)');
            assert.ok(Math.abs(step.itemLeft + step.connectorLeft + 1 - step.center) <= 1);
            assert.ok(Math.abs(step.center - next.center) <= 1);
            assert.ok(Math.abs(step.connectorTop + step.connectorHeight + step.top - next.top) <= 1,
              'Connector reaches the next marker without extending beyond it at ' + width);
            assert.ok(next.top > step.bottom);
          }
        }
        const chapterGeometry = await page.locator('ul[aria-label="Explora las tres oportunidades para conductores"] button').evaluateAll(buttons =>
          buttons.map(button => {
            const rect = button.getBoundingClientRect();
            return { height: rect.height, left: rect.left, right: rect.right,
              overflow: button.scrollWidth > button.clientWidth + 1 };
          }));
        assert.equal(chapterGeometry.length, 3);
        assert.ok(chapterGeometry.every(button => button.height >= 44 && !button.overflow &&
          button.left >= -1 && button.right <= width + 1),
          `Driver ${width}px: chapter controls must remain readable and touch accessible.`);
        if (width <= 800) {
          const order = await page.locator('section[aria-labelledby="hero-title"]').evaluate(hero => {
            const cta = hero.querySelector('a[href="#calculadora"]');
            const taxi = hero.querySelector('figure');
            const choices = hero.querySelector('ul[aria-label="Explora las tres oportunidades para conductores"]');
            if (!cta || !taxi || !choices) return null;
            return {
              ctaBottom: cta.getBoundingClientRect().bottom,
              taxiTop: taxi.getBoundingClientRect().top,
              taxiBottom: taxi.getBoundingClientRect().bottom,
              choicesTop: choices.getBoundingClientRect().top,
            };
          });
          assert.ok(order, `Driver ${width}px: missing CTA, taxi or earning choices.`);
          assert.ok(order.taxiTop >= order.ctaBottom - 2,
            `Driver ${width}px: approved taxi must follow the primary CTA.`);
          assert.ok(order.choicesTop >= order.taxiBottom - 2,
            `Driver ${width}px: earning chapters must follow the taxi image.`);
        }
        if ([320, 390, 768, 1440].includes(width)) await assertPassengerScene(page, base, `Driver ${width}px`);
        await page.evaluate(() => scrollTo(0, 0));
        if (screenshots) {
          if ([320, 390].includes(width)) await page.screenshot({ path: path.join(screenshots, `driver-landing-${width}-first-viewport.png`) });
          await page.screenshot({ path: path.join(screenshots, `driver-landing-${width}.png`), fullPage: true });
        }
      }
    });

    await check('Observe compact-height Driver first viewport without changing layout', async () => {
      await observeDriverCompactHeights(page, 'reduced-motion', screenshots);
    });

    await check('Driver CSS zoom200% stress preserves reflow and keyboard controls in portrait, landscape and desktop', async () => {
      await assertCssZoomReflow(page, {
        label: 'Driver',
        essentialSelectors: ['#hero-title', amountSelector, '#driver-lab-ads', '#driver-lab-sales', '#driver-lab-referrals'],
        controlSelectors: ['section[aria-labelledby="hero-title"] a[href="#calculadora"]',
          'header a[href="/driver/login"]', '#driver-lab-ads', '#driver-lab-sales', '#driver-lab-referrals'],
        exerciseControls: async scenario => {
          await assertLabGeometry(page, scenario);
          for (const id of ['driver-lab-ads', 'driver-lab-sales', 'driver-lab-referrals']) {
            const control = page.locator(`#${id}`);
            const original = Number(await control.inputValue());
            const before = monetaryAmount(await page.locator(amountSelector).innerText());
            const next = original < Number(await control.getAttribute('max')) ? original + 1 : original - 1;
            await setRangeWithKeyboard(control, next);
            assert.equal(monetaryAmount(await page.locator(amountSelector).innerText()), before + (next - original) * 500,
              `${scenario}: ${id} must update the educational total.`);
            await setRangeWithKeyboard(control, original);
            assert.equal(monetaryAmount(await page.locator(amountSelector).innerText()), before);
          }
          const original = [];
          for (const id of ['driver-lab-ads', 'driver-lab-sales', 'driver-lab-referrals']) {
            const control = page.locator(`#${id}`);
            original.push([control, Number(await control.inputValue())]);
            await setRangeWithKeyboard(control, Number(await control.getAttribute('max')));
          }
          assert.equal(monetaryAmount(await page.locator(amountSelector).innerText()), 107500,
            `${scenario}: the largest educational UI example must remain complete.`);
          await assertLabGeometry(page, `${scenario} maximum example`);
          for (const [control, value] of original) await setRangeWithKeyboard(control, value);
          await assertLabGeometry(page, `${scenario} restored example`);
        },
        capture: screenshots ? size => page.screenshot({
          path: path.join(screenshots, `driver-landing-${size.width}x${size.height}-css-zoom200-stress.png`),
          fullPage: true,
        }) : undefined,
      });
    });

    await check('Reduced motion suppresses nontrivial animations', async () => {
      assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
      const moving = await page.evaluate(() => document.getAnimations().filter(animation => {
        const duration = animation.effect?.getComputedTiming().duration;
        return animation.playState === 'running' && typeof duration === 'number' && duration > 1;
      }).length);
      assert.equal(moving, 0);
      const caption = page.locator('[data-driver-passenger-scene] figcaption');
      const captionStyle = await caption.evaluate(element => {
        const style = getComputedStyle(element);
        return { animation: style.animationName, translate: style.translate,
          opacity: style.opacity, visibility: style.visibility };
      });
      assert.deepEqual(captionStyle, { animation: 'none', translate: 'none',
        opacity: '1', visibility: 'visible' }, 'Reduced motion keeps the passenger caption static and readable.');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
      assert.equal(await page.evaluate(() => window.__landingAmountAnimations.length), 0,
        'Reduced motion must suppress feedback throughout the earnings keyboard fixtures.');
    });

    await check('Normal driver motion responds to an amount change for 180ms without entrance animation or focus loss', async () => {
      const normal = await browser.newContext({ viewport: { width: 1440, height: 1000 },
        reducedMotion: 'no-preference', serviceWorkers: 'block' });
      await guardContext(normal, base, { remote, api, workers });
      await installAmountFeedbackProbe(normal, amountSelector);
      const normalPage = await normal.newPage();
      recordErrors(normalPage, errors, failedRequests, 'normal-motion');
      try {
        const response = await normalPage.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
        assert.equal(response.status(), 200);
        await normalPage.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
        const reject = normalPage.getByRole('button', { name: 'Rechazar opcionales', exact: true });
        await reject.waitFor({ state: 'visible' });
        await reject.click();
        await reject.waitFor({ state: 'hidden' });

        // The editorial accent tracks scroll in both directions without hiding text.
        const supported = await normalPage.evaluate(() =>
          CSS.supports('view-timeline-name: --tad-benefit-card') &&
          CSS.supports('animation-timeline: --tad-benefit-card'));
        if (supported) {
          for (const width of [320, 1440]) {
            await normalPage.setViewportSize({ width, height: 844 });
            const card = normalPage.locator('[data-driver-benefit-chapter]').first();
            const scaleAt = async portion => {
              await card.evaluate((el, fraction) => {
                const top = el.getBoundingClientRect().top + scrollY;
                scrollTo({ top: top - innerHeight + el.offsetHeight * fraction, behavior: 'instant' });
              }, portion);
              await normalPage.evaluate(() => new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(resolve))));
              return card.evaluate(el => {
                const accent = getComputedStyle(el, '::before');
                return { name: accent.animationName,
                  scale: new DOMMatrixReadOnly(accent.transform).a,
                  opacity: getComputedStyle(el).opacity };
              });
            };
            const early = await scaleAt(0.15);
            const late = await scaleAt(0.9);
            const reverse = await scaleAt(0.15);
            // CSS Modules scopes keyframe names in the compiled Next.js build.
            assert.match(early.name, /(?:^|_)tadBenefitAccent(?:__[-\w]+)?$/);
            assert.equal(late.name, early.name);
            assert.ok(late.scale > early.scale + 0.3, 'Accent expands with scroll at ' + width);
            assert.ok(Math.abs(reverse.scale - early.scale) < 0.1, 'Accent reverses at ' + width);
            assert.equal(late.opacity, '1');
          }
          await normalPage.setViewportSize({ width: 1440, height: 1000 });
        }
        // Exercise the actual scroll-driven passenger caption, not only its keyframe declaration.
        const captionSupported = await normalPage.evaluate(() => CSS.supports('animation-timeline: view()'));
        const caption = normalPage.locator('[data-driver-passenger-scene] figcaption');
        if (captionSupported) {
          for (const width of [320, 1440]) {
            await normalPage.setViewportSize({ width, height: 844 });
            await normalPage.evaluate(() => document.fonts.ready);
            const sampleAt = async position => {
              await caption.evaluate((element, at) => {
                // Subtract the individual translate property: measuring a transformed
                // rectangle directly would shift the reverse-scroll sampling point.
                const style = getComputedStyle(element);
                const y = style.translate === 'none' ? 0 : parseFloat(style.translate.split(' ')[1] || '0');
                const top = element.getBoundingClientRect().top + scrollY - y;
                scrollTo({ top: at === 'entry' ? top - innerHeight - 2 : top, behavior: 'instant' });
              }, position);
              await normalPage.evaluate(() => new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(resolve))));
              return caption.evaluate(element => {
                const style = getComputedStyle(element);
                return { animation: style.animationName,
                  y: style.translate === 'none' ? 0 : parseFloat(style.translate.split(' ')[1] || '0'),
                  opacity: style.opacity, visibility: style.visibility };
              });
            };
            const early = await sampleAt('entry');
            const late = await sampleAt('entered');
            const reverse = await sampleAt('entry');
            assert.match(early.animation, /(?:^|_)tadPassengerCaptionIn(?:__[-\w]+)?$/);
            assert.equal(late.animation, early.animation);
            assert.ok(Number.isFinite(early.y) && early.y >= 6 && early.y <= 8.5,
              'Caption begins with a small displacement at ' + width);
            assert.ok(Math.abs(late.y) <= 1, 'Caption settles as the scene enters at ' + width);
            assert.ok(Math.abs(reverse.y - early.y) <= 1, 'Caption reverses without stale state at ' + width);
            for (const state of [early, late, reverse]) {
              assert.equal(state.opacity, '1', 'Passenger copy must not fade away.');
              assert.equal(state.visibility, 'visible', 'Passenger copy must remain readable.');
            }
            process.stdout.write('DRIVER_PASSENGER_CAPTION_SCROLL ' + width + ': ' +
              JSON.stringify({ early, late, reverse }) + '\n');
          }
        } else {
          assert.equal(await caption.evaluate(element => getComputedStyle(element).animationName), 'none',
            'Unsupported scroll timelines retain a static caption.');
          process.stdout.write('DRIVER_PASSENGER_CAPTION_SCROLL unsupported: static fallback\n');
        }
        // A user may change the OS motion preference with this page already open.
        const motionState = async () => normalPage.evaluate(async () => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const captionStyle = getComputedStyle(document.querySelector('[data-driver-passenger-scene] figcaption'));
          const accentStyle = getComputedStyle(document.querySelector('[data-driver-benefit-chapter]'), '::before');
          return { reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
            caption: captionStyle.animationName, translate: captionStyle.translate,
            opacity: captionStyle.opacity, visibility: captionStyle.visibility,
            accent: accentStyle.animationName, transform: accentStyle.transform };
        });
        const beforePreference = await motionState();
        assert.equal(beforePreference.reduced, false);
        let reducedPreference;
        try {
          await normalPage.emulateMedia({ reducedMotion: 'reduce' });
          reducedPreference = await motionState();
          assert.deepEqual(reducedPreference, { reduced: true, caption: 'none',
            translate: 'none', opacity: '1', visibility: 'visible', accent: 'none',
            transform: 'none' }, 'Live preference change must remove both decorative scroll animations.');
        } finally {
          await normalPage.emulateMedia({ reducedMotion: 'no-preference' });
        }
        const restoredPreference = await motionState();
        assert.equal(restoredPreference.reduced, false);
        assert.equal(restoredPreference.caption, beforePreference.caption);
        assert.equal(restoredPreference.accent, beforePreference.accent);
        assert.equal(restoredPreference.opacity, '1');
        assert.equal(restoredPreference.visibility, 'visible');
        process.stdout.write('DRIVER_LIVE_MOTION_PREFERENCE ' +
          JSON.stringify({ before: beforePreference, reduced: reducedPreference, restored: restoredPreference }) + '\n');
        await normalPage.setViewportSize({ width: 1440, height: 1000 });
        await assertAmountFeedback(normalPage, { outputSelector: amountSelector,
          inputSelector: '#driver-lab-ads', nextValue: 9, nextAmount: 5500 });
      } finally { await normal.close(); }
    });

    await check('Driver native touch ranges update earnings without unintended scrolling', async () => {
      const touch = await browser.newContext({
        viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true,
        reducedMotion: 'reduce', serviceWorkers: 'block',
      });
      await guardContext(touch, base, { remote, api, workers });
      const mobile = await touch.newPage();
      mobile.setDefaultTimeout(15_000);
      recordErrors(mobile, errors, failedRequests, 'touch');
      try {
        const response = await mobile.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
        assert.equal(response.status(), 200);
        const reject = mobile.getByRole('button', { name: 'Rechazar opcionales', exact: true });
        await reject.waitFor({ state: 'visible' });
        await reject.tap();
        await reject.waitFor({ state: 'hidden' });
        assert.ok(await mobile.evaluate(() => navigator.maxTouchPoints > 0));
        const session = await touch.newCDPSession(mobile);
        const ids = ['ads', 'sales', 'referrals'];
        const maxima = [15, 100, 100];
        const values = [8, 1, 1];
        const assertAmounts = async () => {
          for (let i = 0; i < ids.length; i++) {
            assert.equal(await mobile.locator('#driver-lab-' + ids[i]).inputValue(), String(values[i]));
          }
          const monthly = mobile.locator('#calculadora p').filter({ hasText: /^Mensual por anuncios:/ });
          const events = mobile.locator('#calculadora p').filter({ hasText: /^Bonos por eventos:/ });
          assert.equal(monetaryAmount(await monthly.innerText()), values[0] * 500);
          assert.equal(monetaryAmount(await events.innerText()), (values[1] + values[2]) * 500);
          assert.equal(monetaryAmount(await mobile.locator(amountSelector).innerText()),
            (values[0] + values[1] + values[2]) * 500);
        };
        const scroll = () => mobile.evaluate(() => ({ x: scrollX, y: scrollY }));
        const assertStationary = async (before, label) => {
          await mobile.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const after = await scroll();
          assert.ok(Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1,
            label + ': touch changed document scroll: ' + JSON.stringify({ before, after }));
        };
        try {
          await assertAmounts();
          for (const width of [320, 375, 390]) {
            await mobile.setViewportSize({ width, height: 844 });
            assert.equal(await mobile.evaluate(() => innerWidth), width, 'Mobile layout viewport');
            for (let i = 0; i < ids.length; i++) {
              const control = mobile.locator('#driver-lab-' + ids[i]);
              const label = width + 'px ' + ids[i];
              await control.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
              const rect = await control.boundingBox();
              assert.ok(rect && rect.height >= 44 && rect.width > 32, label + ': touch target');
              const left = rect.x + 2;
              const right = rect.x + rect.width - 2;
              const y = rect.y + rect.height / 2;
              assert.ok(left >= 0 && right < width && y >= 0 && y < 844, label + ': target in viewport');
              for (const [x, value] of [[left, 0], [right, maxima[i]]]) {
                const before = await scroll();
                await mobile.touchscreen.tap(x, y);
                values[i] = value;
                await mobile.waitForFunction(({ id, value }) =>
                  document.getElementById('driver-lab-' + id).value === String(value),
                { id: ids[i], value });
                await assertAmounts();
                await assertStationary(before, label + ' tap ' + value);
              }
              // Native touch drag starting on the right thumb, not a synthetic input/change event.
              const before = await scroll();
              const start = rect.x + rect.width - 8;
              const end = rect.x + 8;
              await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start, y }] });
              try {
                for (let step = 1; step <= 8; step++) {
                  await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
                    touchPoints: [{ x: start + (end - start) * step / 8, y }] });
                }
              } finally {
                await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
              }
              values[i] = 0;
              await mobile.waitForFunction(id => document.getElementById('driver-lab-' + id).value === '0', ids[i]);
              await assertAmounts();
              await assertStationary(before, label + ' drag');

              if (maxima[i] === 100) {
                // Check adjacent integer values without assuming a browser-specific
                // thumb width. A bounded search measures addressable CSS-pixel
                // positions, not the precision of a human finger.
                for (const target of [49, 50, 51]) {
                  let low = Math.ceil(left);
                  let high = Math.floor(right);
                  let attempts = 0;
                  let reached = false;
                  while (low <= high && attempts < 10) {
                    const x = Math.floor((low + high) / 2);
                    const beforeTap = await scroll();
                    await mobile.touchscreen.tap(x, y);
                    const observed = Number(await control.inputValue());
                    assert.ok(Number.isInteger(observed) && observed >= 0 && observed <= maxima[i],
                      label + ': native range value');
                    values[i] = observed;
                    await assertAmounts();
                    await assertStationary(beforeTap, label + ' intermediate tap');
                    attempts++;
                    if (observed === target) {
                      reached = true;
                      break;
                    }
                    if (observed < target) low = x + 1;
                    else high = x - 1;
                  }
                  assert.ok(reached, label + ': adjacent value ' + target + ' not addressable');
                }
                const beforeReset = await scroll();
                await mobile.touchscreen.tap(left, y);
                values[i] = 0;
                await mobile.waitForFunction(id => document.getElementById('driver-lab-' + id).value === '0', ids[i]);
                await assertAmounts();
                await assertStationary(beforeReset, label + ' intermediate reset');
              }
            }
            await assertNoHorizontalOverflow(mobile, 'Driver touch ' + width);
            await assertLabGeometry(mobile, 'Driver touch ' + width);
          }
        } finally {
          await session.detach();
        }
      } finally {
        await touch.close();
      }
    });

    await check('Without JavaScript, driver heading, taxi image, earnings controls and total remain visible at all required widths', async () => {
      const noJs = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block',
        viewport: { width: 390, height: 844 } });
      await guardContext(noJs, base, { remote, api, workers });
      const staticPage = await noJs.newPage();
      recordErrors(staticPage, errors, failedRequests, 'no-js');
      try {
        const response = await staticPage.goto(base.href, { waitUntil: 'load', timeout: 60_000 });
        assert.equal(response.status(), 200);
        assert.equal(new URL(staticPage.url()).pathname, '/');
        for (const width of DRIVER_VIEWPORT_WIDTHS) {
          await staticPage.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
          for (const selector of ['#hero-title', '#driver-lab-ads', '#driver-lab-sales', '#driver-lab-referrals',
            'output[for="driver-lab-ads driver-lab-sales driver-lab-referrals"]']) {
            await assertOpaque(staticPage.locator(selector), `Driver no-JS ${width}px ${selector}`);
          }
          for (const card of await staticPage.locator('[data-driver-benefit-chapter]').all()) {
            await assertOpaque(card, `Driver benefit no-JS ${width}px`);
          }
          await assertNoHorizontalOverflow(staticPage, `Driver no-JS ${width}px`);
          await assertDriverMobileHeader(staticPage, `Driver no-JS ${width}px`);
          await assertHeroImage(staticPage, base, `Driver no-JS ${width}px`);
          await assertDriverNarrowHeroViewport(staticPage, `Driver no-JS ${width}px`);
          if ([320, 1440].includes(width)) await assertPassengerScene(staticPage, base, `Driver no-JS ${width}px`);
          await staticPage.evaluate(() => scrollTo(0, 0));
          assert.equal(await staticPage.locator('header a[href="/driver/login"]').count(), 1);
          assert.equal(await staticPage.locator('a[href="/register"]').count(), signupExpected ? 3 : 0);
          assert.equal(await staticPage.locator('section[aria-labelledby="hero-title"] a[href="/register"]').count(), signupExpected ? 1 : 0);
          assert.equal(await staticPage.locator('#calculadora a[href="/register"]').count(), signupExpected ? 1 : 0);
          assert.equal(await staticPage.locator('section[aria-labelledby="closing-title"] a[href="/register"]').count(), signupExpected ? 1 : 0);
          const staticAdjust = staticPage.locator('#calculadora a[href="#driver-lab-ads"]');
          assert.equal(await staticAdjust.isVisible(), width <= 850);
          assert.equal(await staticPage.locator('#driver-lab-next-hint').count(), 1);
          const staticHeroNote = staticPage.locator('#driver-hero-participation-note');
          assert.equal(await staticHeroNote.count(), 1);
          assert.equal(await staticHeroNote.isVisible(), true);
          assert.match(await staticHeroNote.innerText(), /sujetas a revisión, disponibilidad y condiciones/);
          if (signupExpected) {
            assert.doesNotMatch(await staticHeroNote.innerText(), /Registro público no disponible/);
          } else {
            assert.match(await staticHeroNote.innerText(), /^Registro público no disponible\./);
          }
          const staticClosing = staticPage.locator('section[aria-labelledby="closing-title"]');
          assert.equal(await staticClosing.getByRole('link', { name: 'Ya tengo cuenta', exact: true }).getAttribute('href'), '/driver/login');
          if (!signupExpected) {
            assert.match(await staticClosing.innerText(), /El registro público no está disponible en este momento/);
          }
          if (screenshots) await staticPage.screenshot({
            path: path.join(screenshots, `driver-landing-${width}-no-js.png`), fullPage: true });
        }
        await observeDriverCompactHeights(staticPage, 'no-js', screenshots);
      } finally { await noJs.close(); }
    });

    await check('Public page initializes no service worker, API or private stored state', async () => {
      assert.deepEqual(await page.evaluate(() => window.__driverLandingEffects.registrations), []);
      assert.deepEqual(workers, []);
      const registrations = await page.evaluate(async () => 'serviceWorker' in navigator
        ? (await navigator.serviceWorker.getRegistrations()).length : 0);
      assert.equal(registrations, 0);
      assert.deepEqual(api, []);
      const privateKeys = await page.evaluate(() => Object.keys(localStorage)
        .filter(key => /^(sb-|supabase)|react-query|offline-queue|driver-session|auth-token/i.test(key)));
      assert.deepEqual(privateKeys, []);
    });

    await check('Public interactions make no remote requests or JavaScript errors', async () => {
      assert.deepEqual(remote, [], 'Unexpected network requests were blocked.');
      assert.deepEqual(errors, [], 'Browser errors occurred.');
      assert.deepEqual(failedRequests, [], 'Requests failed or returned HTTP errors, including missing hero assets.');
      assert.equal(new URL(page.url()).origin, base.origin);
      assert.equal(new URL(page.url()).pathname, '/');
    });
    process.stdout.write(JSON.stringify({ result: 'PASS', checks: results.length, baseUrl: base.href,
      screenshots, omitted: ['Authenticated login and dashboard', 'Registration submission',
        'Real API, earnings or financial data', 'Production deployment', 'Comprehensive accessibility audit',
        'Native browser zoom certification'],
    }, null, 2) + '\n');
  } finally { await browser.close(); }
}

main().catch(error => {
  process.stderr.write(`FAIL ${error.message}\n${results.length} earlier checks passed; remaining checks were not run.\n`);
  process.exitCode = 1;
});
