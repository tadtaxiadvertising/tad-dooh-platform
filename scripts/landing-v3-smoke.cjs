#!/usr/bin/env node
'use strict';

// Read-only public landing acceptance. Start a server separately with isolated config.
// LANDING_BASE_URL=http://127.0.0.1:3003 node scripts/landing-v3-smoke.cjs
// LANDING_SCREENSHOT_DIR is optional and must be absolute, outside this repository.
// No portal navigation, API calls, service workers or remote requests are allowed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { assertInlineCookieSettings, VIEWPORT_WIDTHS, assertOpaque, assertNoHorizontalOverflow,
  assertCssZoomReflow, setRangeWithKeyboard, installAmountFeedbackProbe, assertAmountFeedback } = require('./landing-browser-contracts.cjs');

const ROOT = path.resolve(__dirname, '..');
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const ROLE_LABELS = ['Anunciante', 'Conductor'];

function localBaseUrl(raw) {
  assert.ok(raw, 'Set LANDING_BASE_URL explicitly to an already running local landing.');
  const url = new URL(raw);
  assert.ok(['http:', 'https:'].includes(url.protocol) && LOOPBACK.has(url.hostname),
    'LANDING_BASE_URL must be HTTP(S) loopback.');
  assert.ok(!url.username && !url.password, 'URL credentials are forbidden.');
  assert.equal(url.pathname, '/', 'Use the local site root.');
  assert.ok(!url.search && !url.hash, 'Use a root URL without query or fragment.');
  return url;
}

function loadChromium() {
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
  throw new Error('Playwright is unavailable. No dependency installation was attempted.');
}

function outsideDirectory(supplied, label) {
  if (!supplied) return null;
  assert.ok(path.isAbsolute(supplied), `${label} must be absolute.`);
  const directory = path.resolve(supplied);
  const relative = path.relative(ROOT, directory);
  assert.ok(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative),
    `${label} must be outside the repository.`);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

function gitSha() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
}

function amount(text) {
  const digits = text.replace(/[^\d.,]/g, '').replace(/[.,]\d{2}$/, '').replace(/\D/g, '');
  assert.ok(digits, 'The calculator must show a monetary amount.');
  return Number(digits);
}

async function guardContext(context, base, evidence) {
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    const address = `${target.origin}${target.pathname}`; // Never retain queries.
    if (['data:', 'blob:'].includes(target.protocol)) return route.continue();
    if (target.origin !== base.origin) {
      evidence.remote.push(address);
      return route.abort('blockedbyclient');
    }
    if (!['GET', 'HEAD'].includes(route.request().method()) || target.pathname === '/api'
      || ['/api/', '/auth/v1/', '/rest/v1/', '/realtime/']
      .some(prefix => target.pathname.startsWith(prefix))) {
      evidence.api.push(address);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  if (context.routeWebSocket) {
    await context.routeWebSocket(/.*/, socket => {
      const target = new URL(socket.url());
      const devHmr = process.env.LANDING_ALLOW_DEV_HMR === 'true'
        && ['ws:', 'wss:'].includes(target.protocol) && target.hostname === base.hostname
        && target.port === base.port && !target.username && !target.password
        && target.pathname === '/_next/webpack-hmr';
      if (devHmr) {
        evidence.devHmr.push(`${target.origin}${target.pathname}`);
        socket.connectToServer();
        return;
      }
      evidence.sockets.push(`${target.origin}${target.pathname}`);
      socket.close();
    });
  }
  await context.addInitScript(() => {
    window.__landingWorkerRegistrations = [];
    if ('serviceWorker' in navigator) {
      Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true,
        value: script => {
          window.__landingWorkerRegistrations.push(String(script).split('?')[0]);
          return Promise.reject(new Error('The public smoke forbids service worker registration.'));
        },
      });
    }
  });
  context.on('serviceworker', worker => evidence.workers.push(worker.url().split('?')[0]));
}

function evidenceCollector() {
  return { remote: [], api: [], sockets: [], workers: [], errors: [], console: [], devHmr: [] };
}

function recordErrors(page, evidence) {
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') evidence.console.push(message.text());
  });
}

async function assertAdvertiserHeaderFlow(page, scenario) {
  const header = page.locator('.landing-header');
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  const geometry = await header.evaluate(element => {
    const box = element.getBoundingClientRect();
    const eyebrow = document.querySelector('.landing-hero-copy > .landing-eyebrow');
    const visibleChildren = Array.from(element.children)
      .filter(child => getComputedStyle(child).display !== 'none'
        && child.getBoundingClientRect().height > 0)
      .map(child => {
        const rect = child.getBoundingClientRect();
        return { name: child.className, top: rect.top, bottom: rect.bottom };
      });
    return {
      top: box.top, bottom: box.bottom, children: visibleChildren,
      eyebrowTop: eyebrow?.getBoundingClientRect().top,
      position: getComputedStyle(element).position,
      compact: matchMedia('(max-width: 1050px), (max-height: 500px)').matches,
    };
  });
  assert.equal(geometry.children.length, 3, scenario + ': brand, navigation and login must remain visible.');
  for (const child of geometry.children) {
    assert.ok(child.top >= geometry.top - 1 && child.bottom <= geometry.bottom + 1,
      scenario + ': header child ' + child.name + ' extends outside its header: ' + JSON.stringify(geometry));
  }
  assert.ok(Number.isFinite(geometry.eyebrowTop) && geometry.eyebrowTop >= geometry.bottom - 1,
    scenario + ': header must not overlap the initial hero.');
  assert.equal(geometry.position, geometry.compact ? 'relative' : 'sticky',
    scenario + ': compact headers must scroll away; spacious headers retain sticky navigation.');
}

// Assess the first viewport at normal zoom, not a full-page screenshot.
async function observeMobileHeroViewport(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const copy = document.querySelector('.landing-hero-copy');
    await Promise.allSettled(copy.getAnimations({ subtree: true }).map(animation => animation.finished));
    window.scrollTo({ top: 0, behavior: 'instant' });
  });
  return page.evaluate(() => {
    const rect = selector => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    };
    const visibleHeight = box => Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
    const controls = [...document.querySelectorAll('header .landing-access, header .landing-mobile-menu summary, .landing-hero-actions a')];
    const scene = rect('.landing-hero-stage .landing-scene');
    const screen = rect('.landing-hero-stage .landing-screen');
    return { viewportHeight: innerHeight, header: rect('.landing-header'),
      cta: rect('.landing-hero-actions .landing-button'), sceneVisible: visibleHeight(scene),
      scene, screen, screenVisible: visibleHeight(screen), screenHeight: screen.height,
      screenVisibleRatio: screen.height > 0 ? visibleHeight(screen) / screen.height : 0,
      targets: controls.map(node => node.getBoundingClientRect().height),
      headingFont: parseFloat(getComputedStyle(document.querySelector('#hero-title')).fontSize),
      leadFont: parseFloat(getComputedStyle(document.querySelector('.landing-hero-copy > .landing-lead')).fontSize) };
  });
}

async function assertMobileHeroViewport(page, scenario, photoReady = false) {
  const width = page.viewportSize().width;
  if (![320, 360, 390, 430].includes(width)) return;
  const geometry = await observeMobileHeroViewport(page);
  const detail = scenario + ': ' + JSON.stringify(geometry);
  assert.equal(geometry.targets.length, 5, detail);
  assert.ok(geometry.targets.every(height => height >= 44), 'Mobile touch targets: ' + detail);
  assert.ok(geometry.cta.top >= 0 && geometry.cta.bottom <= geometry.viewportHeight, 'Primary CTA above fold: ' + detail);
  assert.ok(geometry.sceneVisible >= 80, 'Product scene must enter the first viewport: ' + detail);
  assert.ok(geometry.header.height <= 80, 'Compact single-row mobile header: ' + detail);
  if (photoReady) assert.ok(geometry.screenVisible >= 32, 'Photographed tablet must enter the first viewport: ' + detail);
  if (width === 320) {
    assert.ok(geometry.headingFont >= 34 && geometry.leadFont >= 16, 'Preserve headline and body readability at 320px: ' + detail);
    assert.ok(geometry.sceneVisible >= 205, 'Recover product visibility at 320px: ' + detail);
    if (geometry.viewportHeight === 844) {
      // The approved square photo has a screen fixed at 29% of its frame
      // (84.09px at 320px). Test viewport coverage, not an impossible
      // absolute 100px target that would distort the photographic overlay.
      assert.ok(geometry.cta.bottom <= 490, 'Preserve earlier CTA versus 542px baseline: ' + detail);
      assert.ok(geometry.sceneVisible >= 245, 'Preserve measured scene visibility gain: ' + detail);
      if (photoReady) assert.ok(geometry.screenVisibleRatio >= 0.99,
        'Keep the complete photographed display inside the first viewport: ' + detail);
    }
  }
  process.stdout.write('MOBILE_HERO_VIEWPORT ' + detail + '\n');
}

// Compare the same width at 844px before measuring compact spacing. Keep
// photo coverage diagnostic rather than shrinking readable copy to force a fold.
async function observeAdvertiserCompactHeights(page, mode, screenshots, photoReady = false) {
  const original = page.viewportSize();
  try {
    for (const { width, height } of [{ width: 320, height: 568 }, { width: 360, height: 640 },
      { width: 390, height: 667 }]) {
      await page.setViewportSize({ width, height: 844 });
      const baselineLabel = 'Advertiser ' + mode + ' ' + width + 'x844 baseline';
      if (photoReady) await assertCabinPhoto(page, baselineLabel);
      const baseline = await observeMobileHeroViewport(page);
      await page.setViewportSize({ width, height });
      const label = 'Advertiser ' + mode + ' ' + width + 'x' + height;
      if (photoReady) await assertCabinPhoto(page, label);
      else assert.equal(await page.locator('[data-photo-ready]').count(), 0, label);
      const geometry = await observeMobileHeroViewport(page);
      const sceneEarlierPx = baseline.scene.top - geometry.scene.top;
      const screenEarlierPx = baseline.screen.top - geometry.screen.top;
      const detail = label + ': ' + JSON.stringify({ ...geometry, sceneEarlierPx, screenEarlierPx });
      process.stdout.write('ADVERTISER_COMPACT_HERO ' + detail + '\n');
      assert.ok(sceneEarlierPx >= 20 && screenEarlierPx >= 20, 'Recover compact hero whitespace: ' + detail);
      assert.ok(Math.abs(geometry.scene.height - baseline.scene.height) <= 1, 'Keep scene dimensions: ' + detail);
      assert.ok(Math.abs(geometry.screen.height - baseline.screen.height) <= 1, 'Keep screen dimensions: ' + detail);
      assert.equal(geometry.headingFont, baseline.headingFont, detail);
      assert.equal(geometry.leadFont, baseline.leadFont, detail);
      assert.deepEqual(geometry.targets, baseline.targets, detail);
      assert.ok(geometry.cta.bottom <= baseline.cta.bottom, 'CTA must not move later: ' + detail);
      assert.equal(geometry.viewportHeight, height, detail);
      assert.equal(geometry.targets.length, 5, detail);
      assert.ok(geometry.targets.every(target => target >= 44), 'Compact touch targets: ' + detail);
      assert.ok(geometry.cta.top >= 0 && geometry.cta.bottom <= height, 'Compact primary CTA: ' + detail);
      assert.ok(geometry.headingFont >= 34 && geometry.leadFont >= 16, 'Compact readability: ' + detail);
      assert.ok(geometry.scene.height > 0 && geometry.screen.height > 0, 'Product scene retains geometry: ' + detail);
      await assertNoHorizontalOverflow(page, label);
      if (screenshots) await page.screenshot({
        path: path.join(screenshots, 'landing-v5-' + width + 'x' + height + '-advertiser-' + mode + '-first-viewport.png'),
      });
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

// Keep the product before optional controls in source and visual flow.
async function assertCabinPhoto(page, scenario) {
  await page.waitForFunction(() => {
    const img = document.querySelector('[data-cabin-photo]');
    const frame = img?.closest('[data-photo-ready]');
    const mobile = matchMedia('(max-width: 960px)').matches;
    return img?.complete && img.naturalWidth > 0
      && frame?.getAttribute('data-photo-ready') === (mobile ? 'mobile' : 'desktop');
  });
  const geometry = await page.locator('[data-cabin-photo]').evaluate(img => {
    const frame = img.closest('[data-photo-ready]');
    const screen = frame.querySelector('.landing-screen');
    const content = screen.querySelector('.landing-screen-content');
    const plate = frame.getBoundingClientRect();
    const ad = screen.getBoundingClientRect();
    const shell = getComputedStyle(img.closest('.landing-scene'));
    const photo = getComputedStyle(img);
    return {
      source: img.currentSrc,
      mobile: matchMedia('(max-width: 960px)').matches,
      visible: photo.visibility === 'visible',
      shellShadow: shell.boxShadow, shellBorder: shell.borderTopColor,
      photoFilter: photo.filter, photoTransform: photo.transform, photoFit: photo.objectFit,
      actual: [(ad.left-plate.left)/plate.width, (ad.top-plate.top)/plate.height,
        ad.width/plate.width, ad.height/plate.height],
      fits: content.scrollWidth <= content.clientWidth + 1 && content.scrollHeight <= content.clientHeight + 1,
    };
  });
  assert.ok(geometry.visible, scenario + ': decoded photo must be visible');
  assert.ok(geometry.source.endsWith(geometry.mobile ? '/tad-cabin-mobile-v3.webp' : '/tad-cabin-desktop-v3.webp'));
  const expected = geometry.mobile ? [.2044444444,.1844444444,.4766666667,.29]
    : [.4453665284,.1721991701,.2966804979,.270746888];
  for (let i=0;i<4;i++) assert.ok(Math.abs(geometry.actual[i]-expected[i])<.005,
    scenario + ': photographic screen alignment: ' + JSON.stringify(geometry));
  assert.ok(geometry.fits, scenario + ': creative must fit the photographed display');
  assert.notEqual(geometry.shellShadow, 'none', scenario + ': editorial depth');
  assert.equal(geometry.shellBorder, 'rgb(209, 209, 209)', scenario + ': neutral frame border');
  assert.equal(geometry.photoFilter, 'none', scenario + ': no photographic recoloring');
  assert.equal(geometry.photoTransform, 'none', scenario + ': preserve photo geometry');
  assert.equal(geometry.photoFit, 'contain', scenario + ': retain the full photograph');
}

async function assertExteriorPhoto(scope, label, mobile) {
  const picture = scope.locator('picture[data-exterior-photo]');
  assert.equal(await picture.count(), 1, label + ': one exterior photo per scene');
  // Scroll the scene to activate the proximity observer, then await the selected rendition.
  await scope.scrollIntoViewIfNeeded();
  await picture.locator('img[src]').waitFor({ state: 'attached' });
  await picture.locator('img').evaluate(img => img.decode());
  await picture.locator('img').waitFor({ state: 'visible' });
  const info = await picture.evaluate(element => {
    const img = element.querySelector('img');
    const box = element.getBoundingClientRect();
    const card = element.closest('article');
    const cardStyle = getComputedStyle(card);
    const cardBox = card.getBoundingClientRect();
    return { source: img.currentSrc, width: img.naturalWidth, height: img.naturalHeight,
      ready: element.dataset.exteriorReady, fit: getComputedStyle(img).objectFit,
      visible: getComputedStyle(element).visibility, boxWidth: box.width, boxHeight: box.height,
      narrow: matchMedia('(max-width: 480px)').matches,
      padding: [parseFloat(cardStyle.paddingLeft), parseFloat(cardStyle.paddingRight)],
      contained: box.left >= cardBox.left && box.right <= cardBox.right };
  });
  assert.equal(info.ready, 'true', label);
  assert.equal(info.visible, 'visible', label);
  assert.equal(info.fit, 'contain', label);
  assert.ok(info.boxWidth > 0 && info.boxHeight > 0, label);
  assert.ok(info.source.endsWith(mobile ? '/tad-taxi-exterior-mobile-v1.webp' : '/tad-taxi-exterior-desktop-v1.webp'), label);
  assert.deepEqual([info.width, info.height], mobile ? [960, 720] : [1200, 675], label);
  assert.ok(Math.abs(info.boxWidth / info.boxHeight - info.width / info.height) < 0.01,
    label + ': static frame must match native photo ratio');
  assert.deepEqual(info.padding, info.narrow ? [16, 16] : [24, 24], label + ': editorial inset');
  assert.equal(info.contained, true, label + ': photo stays inside the card');
}

async function assertStoryCabin(scope, label, mobile, brand) {
  const plate = scope.locator('[data-story-cabin-plate]');
  assert.equal(await plate.count(), 1, label);
  await plate.locator('img').evaluate(img => img.decode());
  await plate.locator('img').waitFor({ state: 'visible' });
  const info = await plate.evaluate(element => {
    const photo = element.querySelector('img');
    const ad = element.querySelector('[data-story-cabin-ad]');
    const layer = element.parentElement;
    const frame = element.getBoundingClientRect();
    const box = ad.getBoundingClientRect();
    return {
      source: photo.currentSrc, ready: layer.dataset.storyCabinReady,
      actual: [(box.left-frame.left)/frame.width, (box.top-frame.top)/frame.height,
        box.width/frame.width, box.height/frame.height],
      ratio: frame.width/frame.height,
      fits: ad.scrollHeight <= ad.clientHeight + 1 && ad.scrollWidth <= ad.clientWidth + 1,
      brand: ad.querySelector('strong').textContent,
    };
  });
  assert.equal(info.ready, mobile ? 'mobile' : 'desktop', label);
  assert.ok(info.source.endsWith(mobile ? '/tad-cabin-mobile-v3.webp' : '/tad-cabin-desktop-v3.webp'), label);
  assert.ok(Math.abs(info.ratio - (mobile ? 1 : 1.5)) < .01, label);
  const expected = mobile ? [.2044444444,.1844444444,.4766666667,.29]
    : [.4453665284,.1721991701,.2966804979,.270746888];
  for (let i=0;i<4;i++) assert.ok(Math.abs(info.actual[i]-expected[i]) < .005, label);
  assert.ok(info.fits, label + ': creative fits the V3 screen');
  assert.equal(info.brand, brand, label + ': same local brand');
}

async function assertQrEditorial(page, width, brand, action) {
  const plate = page.locator('#interaccion-qr [data-qr-photo-plate]');
  const layer = plate.locator('[data-qr-photo-ad]').locator('..');
  await plate.scrollIntoViewIfNeeded();
  await layer.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await layer.waitFor({ state: 'visible' });
  const info = await plate.evaluate(element => {
    const ad = element.querySelector('[data-qr-photo-ad]');
    const phone = element.querySelector('[data-qr-photo-phone]');
    const layer = ad.parentElement;
    const photo = layer.querySelector('picture img');
    const rect = element.getBoundingClientRect();
    const a = ad.getBoundingClientRect();
    const p = phone.getBoundingClientRect();
    return {
      rendition: layer.dataset.qrPhotoReady, handReady: layer.dataset.qrHandReady,
      source: photo.currentSrc, ratio: rect.width / rect.height,
      coordinates: [(a.left-rect.left)/rect.width, (a.top-rect.top)/rect.height,
        a.width/rect.width, a.height/rect.height],
      overlap: a.left<p.right && a.right>p.left && a.top<p.bottom && a.bottom>p.top,
      fits: ad.scrollWidth<=ad.clientWidth+1 && ad.scrollHeight<=ad.clientHeight+1,
      brand: ad.querySelector('strong').textContent, action: ad.querySelector('small:last-child').textContent,
    };
  });
  const mobile = width <= 960;
  const expected = mobile ? [.2044444444,.1844444444,.4766666667,.29]
    : [.4453665284,.1721991701,.2966804979,.270746888];
  assert.equal(info.rendition, mobile ? 'mobile' : 'desktop');
  assert.equal(info.handReady, 'true');
  assert.ok(info.source.endsWith(mobile ? '/tad-cabin-mobile-v3.webp' : '/tad-cabin-desktop-v3.webp'));
  assert.ok(Math.abs(info.ratio-(mobile?1:1.5))<.01);
  for (let i=0;i<4;i++) assert.ok(Math.abs(info.coordinates[i]-expected[i])<.005);
  assert.ok(info.fits && !info.overlap, 'QR editorial ad and phone geometry: ' + JSON.stringify(info));
  assert.equal(info.brand, brand);
  assert.equal(info.action, action);
}

async function assertQrUnderlay(page, label) {
  const plate = page.locator('#interaccion-qr [data-qr-photo-plate]');
  const info = await plate.evaluate(element => {
    const underlay = element.querySelector('[data-qr-photo-placeholder]');
    const svg = element.querySelector('img[src="/qr-passenger-journey.svg"]');
    const photo = element.querySelector('[data-qr-photo-ad]').parentElement;
    const frame = element.getBoundingClientRect();
    const box = underlay.getBoundingClientRect();
    const style = getComputedStyle(underlay);
    return {
      width: frame.width, height: frame.height,
      sameSize: Math.abs(frame.width-box.width)<1 && Math.abs(frame.height-box.height)<1,
      text: underlay.textContent.trim(), hidden: underlay.getAttribute('aria-hidden'),
      visible: style.visibility, background: style.backgroundColor, color: style.color,
      svgBackground: getComputedStyle(svg).backgroundColor,
      svgReady: svg.complete && svg.naturalWidth > 0,
      photoVisible: getComputedStyle(photo).visibility,
    };
  });
  assert.ok(info.width > 0 && info.height > 0 && info.sameSize, label);
  assert.equal(info.text, 'De la pantalla al celular', label);
  assert.equal(info.hidden, 'true', label);
  assert.equal(info.visible, 'visible', label);
  assert.equal(info.background, 'rgb(23, 23, 23)', label);
  assert.equal(info.color, 'rgb(255, 255, 255)', label);
  assert.equal(info.svgBackground, 'rgba(0, 0, 0, 0)', label);
  assert.equal(info.photoVisible, 'hidden', label);
  return info;
}

async function assertCreativeEntry(page, label) {
  const entry = page.locator('#interaccion-qr a[href="#creative-preview-title"]');
  const heading = page.locator('#creative-preview-title');
  const before = await page.locator('#hero-brand-name').inputValue();
  const price = await page.locator('#budget-total').innerText();
  await entry.press('Enter');
  await page.waitForURL(url => url.hash === '#creative-preview-title');
  await page.waitForFunction(() => document.activeElement === document.getElementById('creative-preview-title'));
  assert.equal(await heading.getAttribute('tabindex'), '-1', label);
  const state = await heading.evaluate(element => {
    const style = getComputedStyle(element);
    return { visible: element.matches(':focus-visible'), color: style.outlineColor,
      width: style.outlineWidth, style: style.outlineStyle,
      top: element.getBoundingClientRect().top,
      bottom: element.getBoundingClientRect().bottom,
      headerBottom: document.querySelector('.landing-header').getBoundingClientRect().bottom,
      scrollMargin: style.scrollMarginTop, viewportHeight: innerHeight };
  });
  const { visible, color, width, style, ...geometry } = state;
  assert.deepEqual({ visible, color, width, style },
    { visible: true, color: 'rgb(23, 23, 23)', width: '3px', style: 'solid' }, label);
  // Record native fragment placement separately: do not infer clearance from the CSS margin.
  process.stdout.write('CREATIVE_ENTRY_GEOMETRY ' + label + ': ' + JSON.stringify(geometry) + '\n');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#creative-preview-file').evaluate(el => document.activeElement === el), true,
    label + ': next Tab reaches the local file selector');
  assert.equal(await page.locator('#hero-brand-name').inputValue(), before, label);
  assert.equal(await page.locator('#budget-total').innerText(), price, label);
}

async function assertCinematicEntry(page, label) {
  const entry = page.locator('#hero-story');
  const story = page.locator('#motion-story');
  const before = await page.locator('#hero-brand-name').inputValue();
  const price = await page.locator('#budget-total').innerText();
  assert.equal(await entry.getAttribute('href'), '#motion-story', label);
  await entry.press('Enter');
  await page.waitForFunction(() => location.hash === '#motion-story' &&
    document.activeElement === document.getElementById('motion-story')).catch(async error => {
    const state = await story.evaluate(element => ({
      hashMatches: location.hash === '#motion-story',
      targetFocused: document.activeElement === element,
      focusTag: document.activeElement?.tagName,
    }));
    throw new Error(label + ': native narrative focus failed: ' + JSON.stringify(state), { cause: error });
  });
  assert.equal(await story.getAttribute('tabindex'), '-1', label);
  const focus = await story.evaluate(element => {
    const style = getComputedStyle(element);
    return { visible: element.matches(':focus-visible'), color: style.outlineColor,
      width: style.outlineWidth, style: style.outlineStyle };
  });
  assert.deepEqual(focus, { visible: true, color: 'rgb(23, 23, 23)',
    width: '3px', style: 'solid' }, label + ': native narrative region receives visible focus');
  await page.waitForFunction(() => {
    const top = document.getElementById('motion-story').getBoundingClientRect().top;
    const header = document.querySelector('.landing-header').getBoundingClientRect().bottom;
    return top >= Math.max(0, header) - 2 && top < innerHeight;
  }).catch(async error => {
    const geometry = await story.evaluate(element => ({
      top: element.getBoundingClientRect().top,
      headerBottom: document.querySelector('.landing-header').getBoundingClientRect().bottom,
      scrollMargin: getComputedStyle(element).scrollMarginTop,
      viewportHeight: innerHeight,
    }));
    throw new Error(label + ': narrative header clearance failed: ' + JSON.stringify(geometry), { cause: error });
  });
  await page.keyboard.press('Tab');
  const next = story.getByRole('link', { name: 'Ver la interacción QR', exact: true });
  assert.equal(await next.evaluate(element => document.activeElement === element), true,
    label + ': next Tab reaches the narrative action');
  assert.equal(await page.locator('#hero-brand-name').inputValue(), before, label);
  assert.equal(await page.locator('#budget-total').innerText(), price, label);
}

async function assertCinematicNext(page, label) {
  const story = page.locator('#motion-story');
  const next = story.getByRole('link', { name: 'Ver la interacción QR', exact: true });
  assert.equal(await next.count(), 1, label + ': one accessible next action');
  assert.equal(await next.getAttribute('href'), '#interaccion-qr', label);
  const before = await page.locator('#hero-brand-name').inputValue();
  const price = await page.locator('#budget-total').innerText();
  await next.focus();
  await next.press('Enter');
  await page.waitForURL(url => url.hash === '#interaccion-qr');
  await page.waitForFunction(() => {
    const target = document.querySelector('#interaccion-qr');
    const heading = document.querySelector('#qr-story-title');
    if (!target || !heading) return false;
    const top = target.getBoundingClientRect().top;
    const nav = document.querySelector('.landing-header');
    const headerBottom = nav ? nav.getBoundingClientRect().bottom : 0;
    const rect = heading.getBoundingClientRect();
    return top >= Math.max(0, headerBottom) - 2 && rect.top >= 0 && rect.top < innerHeight;
  });
  const qrRegion = page.locator('#interaccion-qr');
  await page.waitForFunction(() => document.activeElement === document.getElementById('interaccion-qr'));
  assert.equal(await qrRegion.getAttribute('tabindex'), '-1', label);
  const focusStyle = await qrRegion.evaluate(element => {
    const style = getComputedStyle(element);
    return { visible: element.matches(':focus-visible'), color: style.outlineColor,
      width: style.outlineWidth, style: style.outlineStyle };
  });
  assert.deepEqual(focusStyle, { visible: true, color: 'rgb(23, 23, 23)',
    width: '3px', style: 'solid' }, label + ': native QR region receives visible focus');
  assert.equal(await page.locator('#hero-brand-name').inputValue(), before, label + ': brand preserved');
  assert.equal(await page.locator('#budget-total').innerText(), price, label + ': budget unchanged');
  const direct = page.locator('#interaccion-qr a[href="#experiencia"]');
  assert.equal(await direct.count(), 1, label + ': direct simulator path preserved');
  assert.equal(await direct.isVisible(), true, label);
}

// Browser-only geometry: no text, brand, price, identity or analytics payloads.
function readScrollGeometry() {
  const selectors = {
    hero: '.landing-hero',
    cinematic: '#motion-story',
    qr: '#interaccion-qr',
    creative: 'section[aria-labelledby="creative-preview-title"]',
    journey: '#como-funciona',
    simulator: '#experiencia',
    measurement: '#medicion',
    faq: '#preguntas',
    final: 'section[aria-labelledby="final-title"]',
    footer: 'footer',
  };
  const rect = selector => {
    const elements = document.querySelectorAll(selector);
    if (elements.length !== 1) throw new Error('Expected exactly one scroll landmark: ' + selector);
    const box = elements[0].getBoundingClientRect();
    return { top: Math.round(box.top + scrollY), bottom: Math.round(box.bottom + scrollY), height: Math.round(box.height) };
  };
  const sections = Object.entries(selectors).map(([name, selector]) => ({ name, ...rect(selector) }));
  const landmarks = {
    simulatorStart: rect('#experiencia'),
    simulatorHeading: rect('#experiencia > .landing-section-heading'),
    simulatorIntro: rect('#experiencia .landing-panel-copy'),
    simulatorPreview: rect('#experiencia .landing-preview'),
    simulatorCreative: rect('#experiencia .landing-preview > .landing-creative'),
    firstControl: rect('#campaign-city'),
    budget: rect('#budget-total'),
    resultAction: rect('#campaign-next'),
  };
  return {
    viewport: { width: innerWidth, height: innerHeight },
    documentHeight: document.documentElement.scrollHeight,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    sections, landmarks,
  };
}

async function assertSimulatorCreative(page, label) {
  const creative = page.locator('#experiencia .landing-preview > .landing-creative');
  assert.equal(await creative.count(), 1, label);
  const info = await creative.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const children = [...element.children];
    return {
      hidden: element.getAttribute('aria-hidden'),
      compact: matchMedia('(max-width: 760px)').matches,
      spacing: [style.paddingTop, style.paddingBottom, style.rowGap, getComputedStyle(children[2]).paddingTop],
      copy: children.map(child => child.textContent.trim()),
      fits: children.every(child => {
        const box = child.getBoundingClientRect();
        return box.left >= rect.left - 1 && box.right <= rect.right + 1
          && child.scrollWidth <= child.clientWidth + 1 && box.height > 0;
      }),
    };
  });
  assert.equal(info.hidden, 'true', label + ': illustrative creative semantics');
  assert.deepEqual(info.spacing, info.compact ? ['18px', '18px', '10px', '8px']
    : ['25px', '25px', '16px', '12px'], label + ': creative spacing');
  assert.equal(info.copy.length, 3, label);
  assert.equal(info.copy[0], 'TAD · CREATIVIDAD DE EJEMPLO', label);
  assert.ok(['Algo nuevo llega a tu recorrido.', 'Cerca de tu ciudad. Cerca de tu gente.',
    'Tu marca tiene un nuevo destino.'].includes(info.copy[1]), label + ': objective copy');
  assert.match(info.copy[2], /^(Santo Domingo|Santiago) ↗$/, label + ': city copy');
  assert.ok(info.fits, label + ': creative content must fit: ' + JSON.stringify(info));
}

// Geometry only: do not include customer text, amounts, referral codes or URLs.
function readCommercialResultReflow() {
  const preview = document.querySelector('#experiencia .landing-preview');
  if (!preview) throw new Error('Missing commercial preview');
  const bounds = preview.getBoundingClientRect();
  const selectors = {
    estimate: ':scope > .landing-estimate-detail',
    disclaimer: ':scope > .landing-disclaimer',
    termsHeading: ':scope > .landing-rate-summary > strong',
    termsCopy: ':scope > .landing-rate-summary > p',
    referral: '#campaign-referral-status',
    action: '#campaign-next',
    actionHint: ':scope > .landing-budget-next > p',
  };
  const entries = Object.entries(selectors).map(([name, selector]) => {
    const node = preview.querySelector(selector);
    if (!node) throw new Error('Missing commercial landmark: ' + name);
    if (name === 'referral' && !node.textContent.trim()) return { name, present: false };
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let textNode;
    const fragments = [];
    while ((textNode = walker.nextNode())) {
      if (!textNode.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(textNode);
      fragments.push(...Array.from(range.getClientRects()).filter(box => box.width > 0 && box.height > 0));
    }
    const overflow = Math.max(0, bounds.left - rect.left, rect.right - bounds.right,
      -rect.left, rect.right - innerWidth,
      ...fragments.map(box => Math.max(rect.left - box.left, box.right - rect.right)));
    return { name, present: true, font: parseFloat(style.fontSize),
      visible: style.visibility === 'visible' && rect.height > 0 && fragments.length > 0,
      overflow: Math.round(overflow * 100) / 100,
      scrollOverflow: Math.max(0, node.scrollWidth - node.clientWidth) };
  });
  return { viewport: { width: innerWidth, height: innerHeight },
    zoom: Number(getComputedStyle(document.documentElement).zoom), entries };
}

async function recordCommercialResultReflow(page, label, reports, expectedReferral) {
  const report = { label, ...await page.evaluate(readCommercialResultReflow) };
  reports.push(report);
  // Keep geometry evidence even when a regression fails the gate.
  process.stdout.write('COMMERCIAL_REFLOW ' + JSON.stringify(report) + '\n');
  assert.equal(report.entries.find(entry => entry.name === 'referral').present, expectedReferral,
    label + ': expected referral state');
  for (const entry of report.entries.filter(entry => entry.present)) {
    assert.ok(entry.visible && entry.font >= 13, label + ': visible readable ' + entry.name);
    assert.ok(entry.overflow <= 2 && entry.scrollOverflow <= 1,
      label + ': commercial text must reflow: ' + JSON.stringify(entry));
  }
}

async function assertStaticEditorialRoute(page, label) {
  const chapters = page.locator('#motion-story article');
  assert.equal(await chapters.count(), 3);
  assert.deepEqual(await chapters.locator(':scope > span > strong').allTextContents(),
    ['01 / 03', '02 / 03', '03 / 03']);
  const geometry = await chapters.evaluateAll(cards => cards.map(card => {
    const rect = card.getBoundingClientRect();
    const number = card.querySelector(':scope > span > strong');
    const numberRect = number.getBoundingClientRect();
    const ink = getComputedStyle(number);
    const connector = getComputedStyle(card, '::after');
    return { top: rect.top, bottom: rect.bottom, fits: numberRect.left >= rect.left &&
      numberRect.right <= rect.right && numberRect.width > 0,
      color: ink.color, background: ink.backgroundColor, content: connector.content,
      pointerEvents: connector.pointerEvents, height: parseFloat(connector.height) };
  }));
  for (const card of geometry) {
    assert.ok(card.fits, label + ': number badge stays inside chapter');
    assert.equal(card.color, 'rgb(23, 23, 23)');
    assert.equal(card.background, 'rgb(255, 212, 0)');
  }
  for (let index = 0; index < 2; index++) {
    const gap = geometry[index + 1].top - geometry[index].bottom;
    assert.ok(gap > 0 && Math.abs(gap - geometry[index].height) <= 2,
      label + ': connector bridges the chapter gap');
    assert.equal(geometry[index].content, '""');
    assert.equal(geometry[index].pointerEvents, 'none');
  }
  assert.equal(geometry[2].content, 'none', label + ': no dangling route after last chapter');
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

async function collectScrollGeometry(page, mode) {
  await assertSimulatorCreative(page, mode);
  const geometry = await page.evaluate(readScrollGeometry);
  const result = await page.locator('#experiencia .landing-preview').evaluate(element => {
    const estimate = element.querySelector(':scope > .landing-estimate-detail');
    const disclaimer = element.querySelector(':scope > .landing-disclaimer');
    const terms = element.querySelector(':scope > .landing-rate-summary');
    const next = element.querySelector(':scope > .landing-budget-next');
    const cta = next.querySelector('#campaign-next');
    const [e, d, t, n] = [estimate, disclaimer, terms, next].map(node => getComputedStyle(node));
    return {
      compact: matchMedia('(max-width: 760px)').matches,
      spacing: [e.paddingTop, e.paddingBottom, d.marginTop, d.paddingTop,
        t.marginTop, t.paddingTop, t.paddingBottom, n.marginTop],
      fonts: [estimate, disclaimer, terms.querySelector('strong'), terms.querySelector('p')]
        .map(node => parseFloat(getComputedStyle(node).fontSize)),
      visibleBeforeCta: [estimate, disclaimer, terms].every(node =>
        node.getBoundingClientRect().height > 0 && getComputedStyle(node).visibility === 'visible'
        && node.getBoundingClientRect().bottom <= cta.getBoundingClientRect().top + 1),
      ctaHeight: cta.getBoundingClientRect().height,
    };
  });
  assert.deepEqual(result.spacing, result.compact
    ? ['12px', '12px', '14px', '10px', '16px', '14px', '14px', '16px']
    : ['14px', '14px', '20px', '14px', '22px', '20px', '20px', '22px'],
  mode + ': result spacing');
  assert.ok(result.fonts.every(font => font >= 13) && result.visibleBeforeCta && result.ctaHeight >= 51,
    mode + ': commercial disclosures and full-size CTA');
  const transition = await page.evaluate(() => {
    const journey = document.querySelector('#como-funciona.landing-story-wrap');
    const simulator = document.querySelector('#experiencia.landing-experience');
    return {
      compact: matchMedia('(max-width: 760px)').matches,
      journeyMargin: parseFloat(getComputedStyle(journey).marginTop),
      simulatorPadding: parseFloat(getComputedStyle(simulator).paddingTop),
    };
  });
  assert.equal(transition.simulatorPadding, transition.compact ? 48 : 105,
    mode + ': simulator section padding');
  if (transition.compact) {
    assert.equal(transition.journeyMargin, 36, mode + ': mobile journey spacing');
  } else {
    assert.ok(transition.journeyMargin >= 50 && transition.journeyMargin <= 85,
      mode + ': desktop journey spacing');
  }
  const intro = await page.locator('#experiencia .landing-panel-copy').evaluate(element => {
    const heading = getComputedStyle(element.querySelector('h3'));
    const benefits = getComputedStyle(element.querySelector('ul'));
    const notice = getComputedStyle(element.querySelector('.landing-disclaimer'));
    const cta = element.querySelector('#campaign-intro-next');
    return {
      compact: matchMedia('(max-width: 760px)').matches,
      spacing: [heading.marginTop, heading.marginBottom, benefits.marginTop,
        benefits.marginBottom, benefits.rowGap, notice.marginTop, notice.paddingTop],
      benefits: [...element.querySelectorAll('li')].map(li => li.textContent.trim()),
      noticeFont: parseFloat(notice.fontSize),
      ctaHeight: cta.getBoundingClientRect().height,
    };
  });
  assert.deepEqual(intro.spacing, intro.compact
    ? ['10px', '10px', '14px', '14px', '6px', '12px', '10px']
    : ['17px', '17px', '24px', '24px', '9px', '20px', '14px'], mode + ': simulator intro spacing');
  assert.deepEqual(intro.benefits, ['Presupuesto bajo tu control', 'Contenido sujeto a revisión',
    'Actividad y estimaciones con contexto'], mode + ': simulator benefits preserved');
  assert.ok(intro.noticeFont >= 13 && intro.ctaHeight >= 51,
    mode + ': readable notice and full-size CTA');
  assert.ok(geometry.documentHeight > 0, 'Scroll geometry requires a rendered document');
  for (const section of geometry.sections) {
    assert.ok(Number.isFinite(section.top) && section.height > 0,
      'Scroll geometry requires a rendered landmark: ' + section.name);
  }
  for (const [name, landmark] of Object.entries(geometry.landmarks)) {
    assert.ok(Number.isFinite(landmark.top) && landmark.height > 0,
      'Scroll geometry requires a rendered landmark: ' + name);
  }
  const { simulatorStart, firstControl, budget, resultAction } = geometry.landmarks;
  assert.ok(simulatorStart.top <= firstControl.top && firstControl.top < budget.top
    && budget.top < resultAction.top, 'Simulator landmarks must follow the existing decision flow');
  return { mode, ...geometry };
}

async function assertQrSteps(page, label) {
  const list = page.locator('#interaccion-qr > ol');
  assert.equal(await list.count(), 1, label);
  const info = await list.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const items = [...element.children].map(li => {
      const heading = li.querySelector('h3');
      const copy = li.querySelector('p');
      const rect = li.getBoundingClientRect();
      const fits = [li, heading, copy, heading.parentElement].every(node => {
        const box = node.getBoundingClientRect();
        return box.left >= bounds.left - 1 && box.right <= bounds.right + 1
          && node.scrollWidth <= node.clientWidth + 1;
      });
      return { heading: heading.textContent.trim(), copy: copy.textContent.trim(),
        top: rect.top, bottom: rect.bottom, fits, font: parseFloat(getComputedStyle(copy).fontSize),
        visible: getComputedStyle(copy).visibility === 'visible' && copy.getBoundingClientRect().height > 0 };
    });
    return { items, available: element.parentElement.clientWidth,
      gap: getComputedStyle(element).rowGap, columns: getComputedStyle(element).gridTemplateColumns,
      left: bounds.left, right: bounds.right, viewport: innerWidth };
  });
  assert.equal(info.items.length, 3, label);
  assert.deepEqual(info.items.map(item => item.heading), [
    'El pasajero descubre la promoción', 'Decide escanear el QR', 'Explora la oferta de la marca',
  ], label);
  assert.match(info.items[0].copy, /reposacabezas del copiloto/);
  assert.match(info.items[1].copy, /voluntariamente/);
  assert.match(info.items[2].copy, /no implica una compra garantizada/);
  assert.ok(info.left >= -1 && info.right <= info.viewport + 1, label + ': list bounds');
  for (const item of info.items) assert.ok(item.visible && item.fits && item.font >= 13,
    label + ': step text must fit and remain readable: ' + JSON.stringify(item));
  if (info.available <= 924) {
    assert.equal(info.gap, '0px', label + ': compact list');
    for (let i = 1; i < info.items.length; i++) assert.ok(info.items[i].top >= info.items[i - 1].bottom - 1,
      label + ': sequential list rows');
  } else {
    assert.equal(info.gap, '18px', label + ': desktop cards');
  }
}

async function assertAdvertiserProductFirst(page, scenario) {
  const hero = page.locator('.landing-hero');
  const geometry = await hero.evaluate(element => {
    const selectors = ['#hero-title', '.landing-hero-actions', '.landing-hero-proof',
      '.landing-hero-stage .landing-scene', '.landing-hero-cities', '.landing-hero-steps',
      '#hero-campaign-objective', '#hero-brand-name'];
    const nodes = selectors.map(selector => [...element.querySelectorAll(selector)]);
    if (nodes.some(group => group.length !== 1)) return { counts: nodes.map(group => group.length) };
    const items = nodes.map(group => group[0]);
    const boxes = items.map(node => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    });
    return {
      counts: nodes.map(group => group.length), boxes,
      ordered: items.slice(1).every((node, index) =>
        Boolean(items[index].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)),
      narrow: matchMedia('(max-width: 760px)').matches,
    };
  });
  assert.deepEqual(geometry.counts, Array(8).fill(1), scenario + ': one of each hero element');
  assert.equal(geometry.ordered, true, scenario + ': product must precede optional controls in DOM order');
  assert.ok(geometry.boxes.every(box => box.width > 0 && box.height > 0), scenario + ': all hero elements visible');
  const scene = geometry.boxes[3];
  for (const control of geometry.boxes.slice(4)) {
    assert.ok(control.top >= scene.bottom - 1, scenario + ': personalization must follow the scene');
  }
  if (geometry.narrow) {
    assert.ok(scene.top >= geometry.boxes[2].bottom - 1, scenario + ': mobile scene follows the trust copy and CTA');
  }
}

async function selectRole(scope, name, keyboard = false) {
  const button = scope.getByRole('button', { name, exact: true });
  assert.equal(await button.count(), 1, `Expected exactly one ${name} selector in this section.`);
  if (keyboard) {
    await button.focus();
    assert.equal(await button.evaluate(element => element === document.activeElement), true);
    await button.press('Enter');
  } else await button.click();
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  for (const other of ROLE_LABELS.filter(role => role !== name)) {
    assert.equal(await scope.getByRole('button', { name: other, exact: true })
      .getAttribute('aria-pressed'), 'false');
  }
}

async function pressRange(input, key, expected) {
  await input.focus();
  await input.press(key);
  assert.equal(await input.inputValue(), String(expected));
}

async function rejectCookies(page) {
  const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
  await reject.waitFor({ state: 'visible' });
  await reject.click();
  await reject.waitFor({ state: 'hidden' });
  const close = page.getByRole('button', { name: 'Cerrar', exact: true });
  if (await close.isVisible()) await close.click();
}

async function assertNoSideEffects(context, evidence) {
  const workerCalls = [];
  for (const page of context.pages()) workerCalls.push(...await page.evaluate(() =>
    window.__landingWorkerRegistrations || []));
  assert.deepEqual(workerCalls, [], 'Public landing attempted to register a service worker.');
  // Show every failure together: a blocked dev diagnostic must not obscure the
  // JavaScript error that caused it. Explicit development HMR is the sole exception.
  const failures = Object.entries(evidence).filter(([name, values]) => name !== 'devHmr' && values.length > 0);
  assert.deepEqual(failures, [], 'Blocked requests or browser errors were observed.');
}

// Both public brand marks sit on the white editorial canvas. Check actual SVG
// paint, not only the prop or CSS text color (which cannot override explicit fill).
async function assertAdvertiserBrand(page) {
  for (const region of ['header', 'footer']) {
    const logo = page.locator(`${region} a.landing-brand svg[role="img"][aria-label="TAD"]`);
    assert.equal(await logo.count(), 1, `${region}: one accessible brand mark`);
    assert.equal(await logo.isVisible(), true, `${region}: visible brand mark`);
    const fills = await logo.locator('path').evaluateAll(paths =>
      paths.map(path => getComputedStyle(path).fill));
    assert.deepEqual(fills, ['rgb(255, 196, 0)', 'rgb(16, 16, 16)', 'rgb(16, 16, 16)'],
      `${region}: yellow symbol and dark play mark and wordmark on white`);
    const box = await logo.boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, `${region}: nonzero logo size`);
  }
}

async function assertAdvertiserLinks(page) {
  const links = await page.locator('a[href]').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('href')));
  assert.ok(links.includes('/advertiser/login'),
    'Advertiser login must remain discoverable without JavaScript.');
  assert.equal(links.some(link => /tad\.driver\.ibusiness\.com\.do|tad\.adm\.ibusiness\.com\.do|\/driver\/login|\/admin\/login/.test(link)), false,
    'Advertiser public landing must not contain other portals.');
  assert.equal(links.some(link => /\/advertiser\/onboarding/.test(link)), false,
    'Signup should remain gated by default in the isolated smoke environment.');
  const intro = page.locator('#campaign-intro-next');
  assert.equal(await intro.count(), 1);
  assert.equal(new URL(await intro.getAttribute('href'), page.url()).pathname, '/advertiser/login');
  assert.equal(await intro.getAttribute('aria-describedby'), 'campaign-intro-hint');
  assert.equal(await page.locator('#campaign-intro-hint').innerText(),
    'Acceso para anunciantes registrados. La simulación no crea ni guarda una campaña en tu cuenta.');
}

async function main() {
  const base = localBaseUrl(process.env.LANDING_BASE_URL);
  const screenshots = outsideDirectory(process.env.LANDING_SCREENSHOT_DIR, 'LANDING_SCREENSHOT_DIR');
  const browser = await loadChromium().launch({ headless: true });
  const results = [];
  const scrollGeometry = [];
  const commercialResultReflow = [];
  const check = async (name, action) => {
    await action();
    results.push({ check: name, result: 'PASS' });
    process.stdout.write(`PASS ${name}\n`);
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
      reducedMotion: 'reduce', serviceWorkers: 'block' });
    const evidence = evidenceCollector();
    await guardContext(context, base, evidence);
    await installAmountFeedbackProbe(context, '#budget-total');
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    recordErrors(page, evidence);
    const panel = page.locator('#experiencia');
    const hero = page.locator('section').filter({ has: page.locator('#hero-title') });

    await check('Guest root is public with title, locale and SEO metadata', async () => {
      const response = await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      assert.ok(response);
      assert.equal(response.status(), 200);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
      assert.equal((await page.locator('#hero-title').innerText()).replace(/\s+/g, ' ').trim(),
        'Anuncia tu negocio en pantallas dentro de taxis.');
      assert.equal(await page.locator('html').getAttribute('lang'), 'es-DO');
      assert.ok((await page.title()).trim());
      assert.ok(await page.locator('meta[name="description"]').getAttribute('content'));
      assert.ok(await page.locator('meta[property="og:title"]').getAttribute('content'));
      const canonical = new URL(await page.locator('link[rel="canonical"]').getAttribute('href'));
      assert.equal(canonical.pathname, '/');
      assert.equal(canonical.search, '');
      assert.match(await page.locator('header a.landing-brand').getAttribute('aria-label'),
        /TAD Taxi Advertising/i, 'The accessible brand name must include its visible desktop tagline.');
    });

    await check('Crawler metadata is public, canonical and excludes private routes', async () => {
      const canonicalHref = await page.locator('link[rel="canonical"]').getAttribute('href');
      assert.ok(canonicalHref, 'Canonical URL must be present');
      // Next may omit the trailing slash when serializing the origin.
      // URL normalization preserves strict protocol, host, path and query checks.
      const canonical = new URL(canonicalHref).href;
      assert.equal(canonical, 'https://tad.anunciante.ibusiness.com.do/');
      const robots = await page.request.get(new URL('/robots.txt', base).href, { maxRedirects: 0 });
      assert.equal(robots.status(), 200);
      assert.match(robots.headers()['content-type'] || '', /^text\/plain\b/i);
      const directives = (await robots.text()).trim().split(/\r?\n/);
      assert.ok(directives.includes('User-agent: *'));
      for (const prefix of ['/advertiser/', '/api/', '/login', '/register', '/check-in']) {
        assert.ok(directives.includes('Disallow: ' + prefix));
      }
      assert.ok(directives.includes('Sitemap: ' + canonical + 'sitemap.xml'));
      assert.ok(!directives.includes('Disallow: /'));
      const sitemap = await page.request.get(new URL('/sitemap.xml', base).href, { maxRedirects: 0 });
      assert.equal(sitemap.status(), 200);
      assert.match(sitemap.headers()['content-type'] || '', /^(application|text)\/xml\b/i);
      const locations = await page.evaluate(xml => {
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        if (document.querySelector('parsererror')) throw new Error('Invalid sitemap XML');
        return [...document.getElementsByTagNameNS('http://www.sitemaps.org/schemas/sitemap/0.9', 'loc')]
          .map(node => node.textContent);
      }, await sitemap.text());
      assert.deepEqual(locations, [canonical], 'Only the canonical public landing belongs in this acquisition sitemap');
    });

    await check('Advertiser white motion narrative has accessible reduced-motion chapters', async () => {
      const story = page.locator('#motion-story');
      assert.equal(await story.count(), 1, 'The scroll story must have one anchor.');
      assert.equal(await story.evaluate(element => getComputedStyle(element).backgroundColor),
        'rgb(255, 255, 255)', 'The narrative should sit on the white page canvas.');
      assert.equal(await story.locator('article').count(), 3, 'All three chapters must remain in the DOM.');
      assert.equal(await story.locator('[data-tad-stage]').count(), 0, 'Reduced-motion clients must not mount the cinematic engine.');
      assert.equal(await story.locator('article').first().isVisible(), true,
        'Reduced-motion visitors must receive a readable static sequence.');
      await assertStaticEditorialRoute(page, 'Advertiser reduced motion');
      const reportGuide = story.locator('article').last().locator('[data-report-metrics]');
      assert.equal(await reportGuide.isVisible(), true);
      assert.deepEqual(await reportGuide.locator('dt').allTextContents(),
        ['Reproducciones', 'Impresiones estimadas', 'Personas alcanzadas']);
      assert.match(await story.locator('article').last().innerText(),
        /SIN DATOS OPERATIVOS NI MÉTRICAS REALES/);
      const next = story.getByRole('link', { name: 'Ver la interacción QR', exact: true });
      assert.equal(await next.count(), 1, 'Only the visible narrative CTA is accessible.');
      assert.equal(await next.getAttribute('href'), '#interaccion-qr');
      assert.equal(await next.isVisible(), true, 'The static sequence must retain its CTA.');
    });

    await check('Fresh visitor may reject optional cookies', async () => {
      const banner = page.locator('section[aria-labelledby="tad-cookie-title"]');
      await banner.waitFor({ state: 'visible' });
      const frame = await banner.evaluate(el => {
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return { position: style.position, background: style.backgroundColor,
          zIndex: Number(style.zIndex), overflow: style.overflowY, top: rect.top,
          bottom: rect.bottom, left: rect.left, right: rect.right,
          width: innerWidth, height: innerHeight, boxHeight: rect.height };
      });
      assert.equal(frame.position, 'fixed');
      assert.equal(frame.background, 'rgb(16, 16, 20)');
      assert.equal(frame.zIndex, 220);
      assert.equal(frame.overflow, 'auto');
      assert.ok(Math.abs(frame.bottom - frame.height) <= 1 && Math.abs(frame.left) <= 1
        && Math.abs(frame.right - frame.width) <= 1 && frame.boxHeight <= frame.height * 0.85 + 1,
        'Public Tailwind sources must preserve the consent banner viewport geometry.');
      for (const name of ['Rechazar opcionales', 'Personalizar', 'Aceptar opcionales']) {
        const action = banner.getByRole('button', { name, exact: true });
        assert.ok((await action.boundingBox()).height >= 44, name + ': consent target');
      }
      const policy = page.getByRole('link', { name: 'Ver política e inventario', exact: true });
      assert.match(await policy.evaluate(element => getComputedStyle(element).textDecorationLine),
        /underline/, 'The cookie policy link must remain distinguishable without relying on color.');
      await rejectCookies(page);
      assert.equal(await page.locator('main').evaluate(element => document.activeElement === element), true,
        'First cookie decision must return focus to content without jumping to footer.');
      assert.ok(await page.evaluate(() => scrollY < innerHeight), 'Initial decision must not jump to footer.');
    });

    await check('Public advertiser cookie settings stay in flow and remain keyboard accessible', async () => {
      await assertInlineCookieSettings(page, 'Advertiser');
    });

    await check('Hero responsive preload requests only the matching cabin photo on fresh navigation', async () => {
      for (const width of [390, 960, 961, 1440]) {
        const fresh = await browser.newContext({ viewport: { width, height: 844 },
          reducedMotion: 'reduce', serviceWorkers: 'block' });
        const freshEvidence = evidenceCollector();
        await guardContext(fresh, base, freshEvidence);
        const freshPage = await fresh.newPage();
        recordErrors(freshPage, freshEvidence);
        const requests = [];
        freshPage.on('request', request => {
          const pathname = new URL(request.url()).pathname;
          if (/^\/tad-cabin-(mobile|desktop)-v3\.webp$/.test(pathname)) requests.push(pathname);
        });
        try {
          const response = await freshPage.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
          assert.equal(response.status(), 200);
          await assertCabinPhoto(freshPage, 'Responsive preload ' + width);
          const expected = '/tad-cabin-' + (width <= 960 ? 'mobile' : 'desktop') + '-v3.webp';
          const links = await freshPage.locator('head link[rel="preload"][as="image"]').evaluateAll(nodes =>
            nodes.filter(node => /^\/tad-cabin-(mobile|desktop)-v3\.webp$/.test(node.getAttribute('href') || ''))
              .map(node => ({ href: node.getAttribute('href'), media: node.media,
                matches: matchMedia(node.media || 'all').matches, priority: node.getAttribute('fetchpriority') })));
          assert.equal(links.length, 2, 'Two media-conditioned head hints at ' + width);
          assert.deepEqual(links.filter(link => link.matches).map(link => link.href), [expected]);
          assert.ok(links.every(link => link.media && link.priority === 'high'));
          assert.deepEqual(requests, [expected], 'No wrong rendition or duplicate cabin transfer at ' + width);
          await assertNoSideEffects(fresh, freshEvidence);
        } finally { await fresh.close(); }
      }
    });

    await check('Exterior photo does not compete with a fresh mobile hero', async () => {
      const fresh = await browser.newContext({ viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const freshEvidence = evidenceCollector();
      await guardContext(fresh, base, freshEvidence);
      const freshPage = await fresh.newPage();
      recordErrors(freshPage, freshEvidence);
      const requests = [];
      freshPage.on('request', request => {
        const pathname = new URL(request.url()).pathname;
        if (/^\/tad-taxi-exterior-(mobile|desktop)-v1\.webp$/.test(pathname)) requests.push(pathname);
      });
      try {
        const response = await freshPage.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
        assert.equal(response.status(), 200);
        await assertCabinPhoto(freshPage, 'Fresh mobile hero');
        assert.equal(await freshPage.locator('picture[data-exterior-photo] img[src]').count(), 0,
          'Below-fold exterior must not receive a source at initial navigation.');
        assert.deepEqual(requests, [], 'No exterior transfer before approaching the story.');
        await assertExteriorPhoto(freshPage.locator('#motion-story [data-static-art="0"]'),
          'Exterior after approaching chapter', true);
        assert.ok(requests.includes('/tad-taxi-exterior-mobile-v1.webp'));
        assert.ok(!requests.includes('/tad-taxi-exterior-desktop-v1.webp'));
        await assertNoSideEffects(fresh, freshEvidence);
      } finally { await fresh.close(); }
    });

    await check('Exterior photography is public and adapts in static narrative', async () => {
      for (const asset of ['tad-taxi-exterior-desktop-v1.webp', 'tad-taxi-exterior-mobile-v1.webp']) {
        const response = await page.request.get(new URL('/' + asset, base).href, { maxRedirects: 0 });
        assert.equal(response.status(), 200, asset + ' must not redirect to login');
        assert.equal((response.headers()['content-type'] || '').split(';')[0].trim(), 'image/webp');
      }
      const original = page.viewportSize();
      try {
        for (const width of [320, 390, 480, 481, 900, 901, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await assertExteriorPhoto(page.locator('#motion-story [data-static-art="0"]'),
            'Static exterior ' + width, width <= 900);
          await assertStaticEditorialRoute(page, 'Advertiser static ' + width);
          await assertNoHorizontalOverflow(page, 'Static exterior ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      }
    });

    await check('Static story cabin retains V3 geometry and local brand across renditions', async () => {
      const original = page.viewportSize();
      const brand = page.locator('#hero-brand-name');
      try {
        await brand.fill('W'.repeat(24));
        for (const width of [390, 960, 961, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          const scene = page.locator('#motion-story [data-static-art="1"]');
          await scene.scrollIntoViewIfNeeded();
          await assertStoryCabin(scene, 'Static cabin ' + width, width <= 960, 'W'.repeat(24));
          await assertNoHorizontalOverflow(page, 'Static cabin ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await brand.fill('');
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      }
    });

    await check('Public shell uses readable TAD palette and preserves action contrast', async () => {
      const ink = 'rgb(23, 23, 23)';
      const yellow = 'rgb(255, 212, 0)';
      for (const selector of ['#hero-title > span', '.landing-hero-steps li > span', '#budget-total']) {
        assert.equal(await page.locator(selector).first().evaluate(el => getComputedStyle(el).color), ink, selector);
      }
      const selected = page.locator('.landing-hero-cities button[aria-pressed="true"]');
      assert.deepEqual(await selected.evaluate(el => {
        const style = getComputedStyle(el);
        return [style.color, style.backgroundColor, style.borderTopColor];
      }), [ink, yellow, ink]);
      const login = page.locator('header a.landing-access');
      await login.hover();
      assert.deepEqual(await login.evaluate(el => {
        const style = getComputedStyle(el);
        return [style.color, style.backgroundColor];
      }), [ink, yellow], 'Login hover must not show yellow text on yellow.');
      await page.mouse.move(0, 0);
      assert.equal(await page.locator('#motion-story-title-static em').evaluate(el => getComputedStyle(el).color), ink);
      for (const label of await page.locator('#motion-story article > span').all()) {
        assert.equal(await label.evaluate(el => getComputedStyle(el).color), 'rgb(82, 82, 82)');
      }
      assert.equal(await page.locator('.landing-final').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(20, 20, 20)');
    });

    await check('Advertiser primary actions share the TAD ink and yellow interaction palette', async () => {
      await assertPrimaryActionPalette(page, [
        page.locator('.landing-hero-actions a.landing-button-primary'),
        page.locator('.landing-budget-next a.landing-button-primary'),
        page.locator('#motion-story').getByRole('link', { name: 'Ver la interacción QR', exact: true }),
        page.locator('.landing-final a.landing-button-primary'),
      ]);
      await page.evaluate(() => scrollTo(0, 0));
    });

    await check('Keyboard focus contrasts with white editorial surfaces and dark closing panel', async () => {
      // Establish keyboard modality without activating a link or submitting data.
      await page.keyboard.press('Tab');
      for (const [selector, expectedColor] of [
        ['header a.landing-brand', 'rgb(23, 23, 23)'],
        ['header a.landing-access', 'rgb(23, 23, 23)'],
        ['.landing-hero-actions a.landing-button-primary', 'rgb(23, 23, 23)'],
        ['#preguntas summary', 'rgb(23, 23, 23)'],
        ['footer a.landing-brand', 'rgb(23, 23, 23)'],
        ['.landing-final a.landing-button-primary', 'rgb(255, 212, 0)'],
      ]) {
        const control = page.locator(selector).first();
        await control.focus();
        const focus = await control.evaluate(element => {
          const style = getComputedStyle(element);
          return {
            visible: element.matches(':focus-visible'),
            color: style.outlineColor,
            style: style.outlineStyle,
            width: Number.parseFloat(style.outlineWidth),
          };
        });
        assert.equal(focus.visible, true, selector);
        assert.equal(focus.color, expectedColor, selector);
        assert.equal(focus.style, 'solid', selector);
        assert.ok(focus.width >= 3, selector);
      }
      await page.locator('header a.landing-brand').focus();
    });

    await check('Advertiser-only landing has no role selector or driver simulator', async () => {
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
      assert.equal(await page.getByText('Simular mi campaña').count(), 1);
      assert.equal(await page.locator('[data-slot-active], #driver-total, .landing-perspectives, .landing-roles').count(), 0);
      await assertAdvertiserLinks(page);
    });

    await check('Cinematic city selection is keyboard-accessible, reversible and synchronized with the campaign', async () => {
      const choices = page.locator('.landing-hero-cities button');
      assert.equal(await choices.count(), 2);
      const santoDomingo = choices.getByText('Santo Domingo');
      const santiago = choices.getByText('Santiago');
      assert.equal(await santoDomingo.getAttribute('aria-pressed'), 'true');
      await santiago.focus();
      await santiago.press('Enter');
      assert.equal(await santiago.getAttribute('aria-pressed'), 'true');
      assert.equal(await santoDomingo.getAttribute('aria-pressed'), 'false');
      assert.equal(await page.locator('.landing-scene').getAttribute('data-city'), 'stgo');
      assert.match(await page.locator('.landing-scene-label').innerText(), /CIUDAD ELEGIDA · SANTIAGO/);
      assert.match(await page.locator('.landing-scene-caption').innerText(), /IMAGEN DE REFERENCIA/);
      assert.equal(await page.locator('[data-story-selected-city]').count(), 0,
        'Static mode does not mount the animated city label.');
      assert.equal(await page.locator('#campaign-city').inputValue(), 'stgo');
      assert.ok((await santiago.evaluate(element => element.getBoundingClientRect().height)) >= 44);
      await santoDomingo.click();
      assert.equal(await santoDomingo.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('.landing-scene').getAttribute('data-city'), 'sd');
      assert.match(await page.locator('.landing-scene-label').innerText(), /CIUDAD ELEGIDA · SANTO DOMINGO/);
      assert.equal(await page.locator('[data-story-selected-city]').count(), 0);
      assert.match(await page.locator('#motion-story [data-static-art="0"]').innerText(), /IMAGEN DE REFERENCIA/);
      assert.equal(await page.locator('#campaign-city').inputValue(), 'sd');
    });

    await check('Illustrative brand preview updates locally without changing the campaign price', async () => {
      const brand = page.locator('#hero-brand-name');
      const screen = page.locator('.landing-screen-content > strong');
      const scene = page.locator('.landing-scene');
      const objective = page.locator('#hero-campaign-objective');
      const totalBefore = await panel.locator('#budget-total').innerText();
      assert.equal(await brand.inputValue(), '');
      assert.equal(await brand.getAttribute('maxlength'), '24');
      assert.equal(await scene.locator('[data-cabin-illustration]').count(), 1);
      assert.match(await scene.getAttribute('aria-label'), /reposacabezas del copiloto/);
      for (const asset of ['tad-cabin-desktop-v3.webp', 'tad-cabin-mobile-v3.webp']) {
        const response = await page.request.get(new URL('/' + asset, base).href, { maxRedirects: 0 });
        assert.equal(response.status(), 200, asset + ' must not redirect to login');
        assert.equal((response.headers()['content-type'] || '').split(';')[0].trim(), 'image/webp');
      }
      await assertCabinPhoto(page, 'initial desktop');
      const mounted = await scene.evaluate(element => {
        const display = element.querySelector('.landing-screen');
        const outer = element.getBoundingClientRect();
        const inner = display.getBoundingClientRect();
        return {
          contained: inner.left >= outer.left && inner.right <= outer.right &&
            inner.top >= outer.top && inner.bottom <= outer.bottom,
          animation: getComputedStyle(display).animationName,
        };
      });
      assert.ok(mounted.contained, 'Mounted screen remains inside the cabin');
      assert.equal(mounted.animation, 'none', 'Mounted screen must not float');
      await brand.fill('Café TAD');
      assert.ok((await screen.innerText()).includes('Café TAD'));
      assert.match(await scene.getAttribute('aria-label'), /marca de ejemplo Café TAD/);
      assert.equal(await panel.locator('#budget-total').innerText(), totalBefore);
      await objective.selectOption('launch');
      assert.equal(await panel.locator('#campaign-objective').inputValue(), 'launch');
      assert.ok((await screen.innerText()).includes('Café TAD'));
      await brand.fill('<img src=x onerror=1>');
      assert.ok((await screen.innerText()).includes('<img src=x onerror=1>'));
      assert.equal(await scene.locator('img:not([data-cabin-photo])').count(), 0, 'Brand text must not become markup.');
      assert.equal(await scene.locator('img[data-cabin-photo]').count(), 1);
      await brand.fill('M'.repeat(24));
      await assertCabinPhoto(page, '24-character brand');
      await brand.press('End');
      await brand.press('N');
      assert.equal(await brand.inputValue(), 'M'.repeat(24), 'Typing past the limit must be blocked.');
      await brand.fill('');
      assert.equal(await scene.getAttribute('data-brand-custom'), null);
      await objective.selectOption('awareness');
      assert.equal(await panel.locator('#budget-total').innerText(), totalBefore);
    });

    await check('Passenger QR simulation opens and resets the local offer by keyboard', async () => {
      const story = page.locator('#interaccion-qr');
      const controls = story.getByRole('group', { name: 'Tipo de promoción ilustrativa' });
      const restaurant = controls.getByRole('button', { name: 'Restaurante' });
      const commerce = controls.getByRole('button', { name: 'Comercio' });
      const event = controls.getByRole('button', { name: 'Evento' });
      assert.equal(await story.count(), 1);
      const heroQr = page.locator('section[aria-labelledby="hero-title"]').getByRole('link', { name: 'Ver la interacción QR' });
      assert.equal(await heroQr.getAttribute('href'), '#interaccion-qr');
      assert.equal(await controls.getByRole('button').count(), 6);
      assert.equal(await restaurant.getAttribute('aria-pressed'), 'true');
      assert.equal(await story.locator('[data-promotion]').getAttribute('data-promotion'), 'restaurante');
      assert.match(await story.innerText(), /Tu próxima parada tiene mucho sabor/);
      const illustration = story.locator('img[src="/qr-passenger-journey.svg"]');
      assert.equal(await illustration.count(), 1, 'The storyboard must use a local illustrated asset.');
      assert.ok((await illustration.getAttribute('alt')).includes('copiloto'));
      const illustrationResponse = await page.request.get(new URL('/qr-passenger-journey.svg', base).href, {
        maxRedirects: 0,
      });
      assert.equal(illustrationResponse.status(), 200, 'Public image must not redirect to login');
      assert.equal((illustrationResponse.headers()['content-type'] || '').split(';')[0].trim().toLowerCase(), 'image/svg+xml');
      await illustration.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const image = document.querySelector('#interaccion-qr img[src="/qr-passenger-journey.svg"]');
        return image && image.complete && image.naturalWidth > 0;
      });

      const handResponse = await page.request.get(new URL('/tad-phone-hand-v1.webp', base).href, { maxRedirects: 0 });
      assert.equal(handResponse.status(), 200);
      assert.equal((handResponse.headers()['content-type'] || '').split(';')[0].trim(), 'image/webp');
      await assertQrEditorial(page, page.viewportSize().width, 'TU RESTAURANTE', 'VER EL MENÚ');

      const accent = await story.locator('h2 span').evaluate(el => {
        const style = getComputedStyle(el);
        return [style.color, style.textDecorationColor, style.textDecorationLine];
      });
      assert.deepEqual(accent, ['rgb(23, 23, 23)', 'rgb(255, 212, 0)', 'underline']);
      const surface = await story.locator('[data-promotion]').evaluate(el => {
        const style = getComputedStyle(el);
        return [style.backgroundColor, style.backgroundImage];
      });
      assert.deepEqual(surface, ['rgb(23, 23, 23)', 'none']);

      // Measure rendered text against its actual solid background, not token names.
      const contrast = await story.evaluate(section => {
        const luminance = color => {
          const channels = color.match(/[\d.]+/g).slice(0, 3).map(value => Number(value) / 255);
          return channels.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
            .reduce((total, value, i) => total + value * [0.2126, 0.7152, 0.0722][i], 0);
        };
        const selectors = ['h2', 'h2 span', 'figure figcaption', 'figure + p', 'h3', '[aria-live="polite"]', 'ol h3', 'ol p'];
        const nodes = selectors.flatMap(selector => [...section.querySelectorAll(selector)]);
        // Include lead, eyebrow, scan instructions and disclaimer without CSS-module hashes.
        nodes.push(...section.querySelectorAll(':scope > p, :scope > div:first-child p, button + p'));
        return [...new Set(nodes)].map(node => {
          let background = node;
          while (background && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)') {
            background = background.parentElement;
          }
          const fg = luminance(getComputedStyle(node).color);
          const bg = luminance(getComputedStyle(background || section).backgroundColor);
          return { label: node.textContent.trim().slice(0, 70), ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) };
        });
      });
      assert.ok(contrast.length >= 10, 'Measure actual QR section text');
      for (const entry of contrast) assert.ok(entry.ratio >= 4.5, 'QR contrast: ' + JSON.stringify(entry));

      await assertQrSteps(page, 'QR desktop steps');
      const brand = page.locator('#hero-brand-name');
      await brand.fill('Café TAD');
      assert.ok((await story.innerText()).includes('Café TAD'),
        'Brand customization must be shared between hero and QR preview.');
      await commerce.focus();
      await commerce.press('Enter');
      assert.equal(await commerce.getAttribute('aria-pressed'), 'true');
      assert.equal(await restaurant.getAttribute('aria-pressed'), 'false');
      assert.equal(await story.locator('[data-promotion]').getAttribute('data-promotion'), 'comercio');
      const visual = story.locator('[data-promotion]');
      const destination = story.locator('#qr-demo-destination');
      const scanState = story.locator('[data-qr-scan-state]');
      const scan = story.getByRole('button', { name: 'Simular escaneo del QR', exact: true });
      assert.equal(await scanState.getAttribute('data-qr-scan-state'), 'ready');
      assert.equal(await visual.getAttribute('data-scanned'), 'false');
      await assertQrEditorial(page, page.viewportSize().width, 'Café TAD', 'VER PRODUCTOS');
      assert.match(await destination.innerText(), /Tu oferta, a un escaneo/);
      assert.ok((await scan.boundingBox()).height >= 44);
      const originalViewport = page.viewportSize();
      assert.ok(originalViewport);
      try {
        for (const width of [320, 390, 800]) {
          await page.setViewportSize({ width, height: 844 });
          await assertQrEditorial(page, width, 'Café TAD', 'VER PRODUCTOS');
          await assertQrSteps(page, 'QR steps ' + width);
          const action = await scan.boundingBox();
          const offer = await destination.boundingBox();
          assert.ok(action && offer, 'QR action and offer must be rendered');
          assert.ok(action.y + action.height <= offer.y + 1,
            `QR action must precede mobile destination at ${width}px`);
        }
      } finally {
        await page.setViewportSize(originalViewport);
      }
      await scan.focus();
      await scan.press('Enter');
      assert.equal(await visual.getAttribute('data-scanned'), 'true');
      assert.match(await destination.innerText(), /Explora el catálogo/);
      assert.equal(await scanState.getAttribute('data-qr-scan-state'), 'complete');
      assert.equal(await scanState.locator('svg').evaluate(el => getComputedStyle(el).animationName),
        'none', 'Reduced-motion QR confirmation must be immediate');
      assert.equal(await destination.locator('svg').evaluate(el => getComputedStyle(el).animationName),
        'none', 'Reduced-motion destination confirmation must be immediate');
      assert.match(await story.locator('[aria-live="polite"]').innerText(), /Escaneo simulado/);
      const offerJump = story.getByRole('link', { name: 'Ver oferta simulada', exact: true });
      const reset = story.getByRole('button', { name: 'Reiniciar demostración', exact: true });
      assert.equal(await reset.evaluate(el => document.activeElement === el), true);
      await commerce.focus();
      await commerce.press('Enter');
      assert.equal(await commerce.getAttribute('aria-pressed'), 'true');
      assert.equal(await visual.getAttribute('data-scanned'), 'true',
        'Re-selecting the current promotion must preserve the simulated offer');
      assert.equal(await scanState.getAttribute('data-qr-scan-state'), 'complete');
      assert.match(await destination.innerText(), /Explora el catálogo/);
      await reset.press('Enter');
      assert.equal(await visual.getAttribute('data-scanned'), 'false');
      assert.equal(await scanState.getAttribute('data-qr-scan-state'), 'ready');
      assert.equal(await offerJump.count(), 0, 'No result link before a simulated scan');
      try {
        for (const width of [320, 390, 800]) {
          await page.setViewportSize({ width, height: 844 });
          await scan.focus();
          await scan.press('Enter');
          assert.equal(await reset.evaluate(el => document.activeElement === el), true,
            'Scan must not steal focus or automatically navigate');
          await commerce.click();
          assert.equal(await visual.getAttribute('data-scanned'), 'true',
            'Current promotion remains open at ' + width + 'px');
          assert.match(await destination.innerText(), /Explora el catálogo/);
          assert.equal(await offerJump.getAttribute('href'), '#qr-demo-destination');
          assert.ok((await offerJump.boundingBox()).height >= 44);
          await offerJump.focus();
          await offerJump.press('Enter');
          assert.equal(new URL(page.url()).hash, '#qr-demo-destination');
          await page.waitForFunction(() => {
            const rect = document.querySelector('#qr-demo-destination').getBoundingClientRect();
            return rect.top >= 88 && rect.bottom <= innerHeight;
          });
          await page.waitForFunction(() => document.activeElement === document.getElementById('qr-demo-destination'));
          const offerFocus = await destination.evaluate(element => {
            const style = getComputedStyle(element);
            return { focused: element.matches(':focus-visible'), color: style.outlineColor,
              width: style.outlineWidth, style: style.outlineStyle, offset: style.outlineOffset,
              background: style.backgroundColor, confirmation: style.boxShadow };
          });
          const { confirmation, ...indicator } = offerFocus;
          assert.deepEqual(indicator, { focused: true, color: 'rgb(23, 23, 23)',
            width: '3px', style: 'solid', offset: '-4px', background: 'rgb(245, 245, 245)' },
          'QR offer receives visible dark native focus at ' + width + 'px');
          assert.match(confirmation, /rgb\(21, 128, 61\).*2px inset/, 'Preserve green scan confirmation');
          assert.match(await destination.innerText(), /Explora el catálogo/);
          assert.equal(await visual.getAttribute('data-scanned'), 'true');
          await reset.press('Enter');
          assert.equal(await offerJump.count(), 0);
        }
        await page.setViewportSize({ width: 1020, height: 844 });
        await scan.press('Enter');
        await reset.focus();
        await page.keyboard.press('Tab');
        assert.equal(await offerJump.evaluate(el => document.activeElement === el), true,
          'Next Tab after scanning reaches the explicit offer link');
        for (const width of [1021, 1440, 390, 1020, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await page.evaluate(() => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const state = await offerJump.evaluate(el => ({
            focused: document.activeElement === el,
            focusVisible: el.matches(':focus-visible'),
            height: el.getBoundingClientRect().height,
          }));
          assert.ok(state.focused && state.focusVisible && state.height >= 44,
            'QR offer link preserves keyboard focus across resize: ' + width + ' ' + JSON.stringify(state));
          assert.equal(await visual.getAttribute('data-scanned'), 'true');
          assert.equal(await visual.getAttribute('data-promotion'), 'comercio');
          await assertNoHorizontalOverflow(page, 'QR offer responsive focus ' + width);
        }
        await offerJump.press('Enter');
        await page.waitForFunction(() => location.hash === '#qr-demo-destination' &&
          document.activeElement === document.getElementById('qr-demo-destination'));
        assert.match(await destination.innerText(), /Explora el catálogo/);
        await reset.press('Enter');
        assert.equal(await offerJump.count(), 0, 'Reset removes the offer link on desktop too');
      } finally {
        await page.setViewportSize(originalViewport);
      }
      await scan.click();
      await event.click();
      assert.equal(await event.getAttribute('aria-pressed'), 'true');
      assert.equal(await visual.getAttribute('data-scanned'), 'false', 'Changing promotion resets scan');
      await scan.click();
      assert.match(await destination.innerText(), /Conoce la programación/);
      for (const [label, key, copy] of [
        ['Inmobiliaria', 'inmobiliaria', /Explora propiedades/],
        ['Hotel', 'hotel', /Descubre tu estancia/],
        ['Servicios', 'servicios', /Conoce nuestros servicios/],
      ]) {
        const previousColor = await visual.locator('[data-qr-creative]').evaluate(el => getComputedStyle(el).backgroundColor);
        const choice = controls.getByRole('button', { name: label, exact: true });
        await choice.focus();
        await choice.press('Enter');
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        assert.equal(await visual.getAttribute('data-promotion'), key);
        assert.equal(await visual.getAttribute('data-scanned'), 'false');
        const nextColor = await visual.locator('[data-qr-creative]').evaluate(el => getComputedStyle(el).backgroundColor);
        assert.notEqual(previousColor, nextColor, 'Sector has a distinct creative palette');
        await scan.click();
        assert.match(await destination.innerText(), copy);
      }
      await brand.fill('W'.repeat(24));
      await assertQrEditorial(page, page.viewportSize().width, 'W'.repeat(24), 'VER SERVICIOS');
      assert.equal(await story.locator('a[href^="http"]').count(), 0,
        'The QR demo must not redirect to a fabricated advertiser URL.');
      assert.match(await story.innerText(), /no son escaneables/i);
      await brand.fill('');
      await restaurant.click();
      assert.equal(await story.locator('[data-promotion]').getAttribute('data-promotion'), 'restaurante');
      assert.equal(await visual.getAttribute('data-scanned'), 'false');
    });

    await check('Cinematic next action leads to the QR demo on mobile and reduced-motion desktop', async () => {
      const original = page.viewportSize();
      try {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
          await page.evaluate(() => {
            history.replaceState(history.state, '', location.pathname + location.search);
            document.documentElement.style.scrollBehavior = 'auto';
          });
          await assertCinematicEntry(page, 'Static narrative entry ' + width);
          await assertCinematicNext(page, 'Static narrative ' + width);
          await page.keyboard.press('Tab');
          assert.equal(await page.locator('#interaccion-qr').getByRole('button', { name: 'Restaurante', exact: true })
            .evaluate(element => document.activeElement === element), true, 'Next Tab reaches the first QR control at ' + width);
          await assertNoHorizontalOverflow(page, 'Narrative next ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await page.evaluate(() => {
          history.replaceState(history.state, '', location.pathname + location.search);
          document.documentElement.style.removeProperty('scroll-behavior');
          window.scrollTo({ top: 0, behavior: 'instant' });
        });
      }
    });

    await check('Campaign story has four controllable keyboard steps', async () => {
      const story = page.locator('#recorrido-campana');
      const steps = story.locator('button[aria-pressed]');
      assert.equal(await steps.count(), 4);
      const assertJourneyFocus = async control => {
        const focus = await control.evaluate(element => {
          const style = getComputedStyle(element);
          return {
            visible: element.matches(':focus-visible'),
            color: style.outlineColor,
            style: style.outlineStyle,
            width: Number.parseFloat(style.outlineWidth),
          };
        });
        assert.equal(focus.visible, true, 'Keyboard navigation must show a focus indicator');
        assert.equal(focus.color, 'rgb(23, 23, 23)', 'Light journey requires a dark focus ring');
        assert.equal(focus.style, 'solid');
        assert.ok(focus.width >= 3, 'Focus indicator must remain clearly visible');
      };
      const simulatorLink = story.getByRole('link', { name: 'Simula tu presupuesto', exact: true });
      assert.equal(await simulatorLink.getAttribute('href'), '#experiencia');
      assert.equal(await page.locator('#experiencia').count(), 1);
      const stageTitles = new Set();
      for (let index = 0; index < 4; index += 1) {
        const step = steps.nth(index);
        await step.focus();
        await step.press('Enter');
        await assertJourneyFocus(step);
        assert.equal(await step.getAttribute('aria-pressed'), 'true');
        assert.equal(await story.locator('button[aria-pressed="true"]').count(), 1);
        const selectedPalette = await step.evaluate(el => {
          const style = getComputedStyle(el);
          const summary = getComputedStyle(el.lastElementChild);
          return { background: style.backgroundColor, border: style.borderTopColor,
            text: style.color, summary: summary.color, shadow: style.boxShadow };
        });
        assert.equal(selectedPalette.background, 'rgb(255, 212, 0)', 'Selected step uses TAD yellow');
        assert.equal(selectedPalette.border, 'rgb(23, 23, 23)', 'Selected step has a dark outline');
        assert.equal(selectedPalette.summary, 'rgb(82, 82, 82)', 'Readable neutral summary on yellow');
        assert.notEqual(selectedPalette.shadow, 'none', 'Selected step is distinguished by an additional outline');
        stageTitles.add(await story.getByRole('heading', { level: 3 }).innerText());
        assert.equal(await simulatorLink.isVisible(), true, 'Budget link is available at every step');
      }
      assert.equal(stageTitles.size, 4, 'Each story step must explain a distinct stage.');
      await steps.nth(3).press('Home');
      assert.equal(await steps.nth(0).getAttribute('aria-pressed'), 'true');
      await steps.nth(0).press('ArrowRight');
      assert.equal(await steps.nth(1).evaluate(element => element === document.activeElement), true);
      assert.equal(await steps.nth(1).getAttribute('aria-pressed'), 'true');
      await assertJourneyFocus(steps.nth(1));
      const next = story.getByRole('button', { name: 'Siguiente', exact: true });
      await next.focus();
      await assertJourneyFocus(next);
      await next.press('Enter');
      assert.equal(await steps.nth(2).getAttribute('aria-pressed'), 'true');
      await assertJourneyFocus(steps.nth(2));
      await steps.nth(3).focus();
      await steps.nth(3).press('Enter');
      assert.equal(await next.isDisabled(), true);
      const original = page.viewportSize();
      try {
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          const link = await simulatorLink.boundingBox();
          assert.ok(link && link.height >= 44 && link.x >= 0 && link.x + link.width <= width + 1,
            'Journey budget link fits viewport at ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
      }
      await simulatorLink.focus();
      await assertJourneyFocus(simulatorLink);
      await simulatorLink.press('Enter');
      await page.waitForFunction(() => location.hash === '#experiencia');
      assert.equal(await steps.nth(3).getAttribute('aria-pressed'), 'true');
    });

    await check('Advertiser conversion links focus the budget region without losing state', async () => {
      const originalViewport = page.viewportSize();
      const target = page.locator('#experiencia');
      const heading = page.locator('#experience-title');
      const brand = page.locator('#hero-brand-name');
      const beforeBrand = await brand.inputValue();
      const beforeBudget = await page.locator('#budget-total').innerText();
      const links = [
        page.locator('.landing-hero-actions a[href="#experiencia"]'),
        page.locator('#interaccion-qr a[href="#experiencia"]'),
        page.locator('section[aria-labelledby="creative-preview-title"] a[href="#experiencia"]'),
        page.locator('#como-funciona a[href="#experiencia"]'),
      ];
      assert.equal(await target.getAttribute('tabindex'), '-1');
      try {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          for (const link of links) {
            assert.equal(await link.count(), 1);
            await link.focus();
            await link.press('Enter');
            await page.waitForFunction(() => location.hash === '#experiencia' &&
              document.activeElement === document.getElementById('experiencia'));
            assert.equal(await target.evaluate(element => element.matches(':focus-visible')), true);
            const outline = await target.evaluate(element => getComputedStyle(element).outlineColor);
            assert.equal(outline, 'rgb(23, 23, 23)');
            await heading.evaluate(element => {
              if (!element.isConnected) throw new Error('Budget heading must remain attached');
            });
            assert.equal(await brand.inputValue(), beforeBrand);
            assert.equal(await page.locator('#budget-total').innerText(), beforeBudget);
          }
        }
      } finally {
        await page.setViewportSize(originalViewport);
      }
    });

    await check('Personalized QR offer and campaign estimate survive a complete keyboard roundtrip', async () => {
      // Isolate non-default selections from the default-price and consent fixtures.
      const journey = await browser.newContext({ viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const journeyEvidence = evidenceCollector();
      try {
        await guardContext(journey, base, journeyEvidence);
        const visitor = await journey.newPage();
        recordErrors(visitor, journeyEvidence);
        const response = await visitor.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
        assert.equal(response.status(), 200);
        await rejectCookies(visitor);
        const qr = visitor.locator('#interaccion-qr');
        const brand = visitor.locator('#hero-brand-name');
        const city = visitor.locator('#campaign-city');
        const objective = visitor.locator('#campaign-objective');
        const cityChoice = await city.evaluate(element =>
          [...element.options].find(option => option.value !== element.value)?.value);
        assert.ok(cityChoice, 'An alternative city must be available.');
        await brand.fill('Café TAD');
        await city.selectOption(cityChoice);
        await objective.selectOption('local');
        await pressRange(visitor.locator('#campaign-screens'), 'ArrowRight', 4);
        await pressRange(visitor.locator('#campaign-months'), 'ArrowRight', 3);
        await visitor.locator('#campaign-production').check();
        const budget = visitor.locator('#budget-total');
        assert.equal(amount(await budget.innerText()), 32500);
        const snapshot = () => visitor.evaluate(() => ({
          brand: document.querySelector('#hero-brand-name').value,
          values: ['campaign-city', 'campaign-objective', 'campaign-screens', 'campaign-months']
            .map(id => document.getElementById(id).value),
          production: document.querySelector('#campaign-production').checked,
          total: document.querySelector('#budget-total').textContent,
          destination: document.querySelector('#campaign-next').getAttribute('href'),
          disclosure: document.querySelector('#budget-total-notice').textContent,
          hint: document.querySelector('#campaign-next-hint').textContent,
          promotion: document.querySelector('#interaccion-qr [data-promotion]').getAttribute('data-promotion'),
          scanned: document.querySelector('#interaccion-qr [data-scanned]').getAttribute('data-scanned'),
        }));
        await assertCinematicNext(visitor, 'Personalized narrative');
        await qr.getByRole('button', { name: 'Comercio', exact: true }).press('Enter');
        await qr.getByRole('button', { name: 'Simular escaneo del QR', exact: true }).press('Enter');
        assert.match(await qr.locator('#qr-demo-destination').innerText(), /Explora el catálogo/);
        const before = await snapshot();
        assert.deepEqual(before.values, [cityChoice, 'local', '4', '3']);
        assert.equal(before.brand, 'Café TAD');
        assert.equal(before.production, true);
        assert.equal(before.promotion, 'comercio');
        assert.equal(before.scanned, 'true');
        assert.equal(before.destination, '/advertiser/login');
        assert.match(before.hint, /La simulación no crea ni guarda una campaña en tu cuenta/);
        assert.equal(await visitor.locator('#campaign-next').getAttribute('aria-describedby'), 'campaign-next-hint');
        const toBudget = qr.getByRole('link', { name: 'Simula tu campaña', exact: true });
        for (let visit = 0; visit < 2; visit += 1) {
          await toBudget.press('Enter');
          await visitor.waitForFunction(() => location.hash === '#experiencia' &&
            document.activeElement === document.getElementById('experiencia'));
          assert.deepEqual(await snapshot(), before, 'Budget navigation preserves all personalized selections and QR state.');
          assert.equal(amount(await budget.innerText()), 32500);
          await assertCinematicNext(visitor, 'Return to personalized QR');
          assert.deepEqual(await snapshot(), before, 'Returning to QR must not reset the offer or estimate.');
        }
        await assertNoSideEffects(journey, journeyEvidence);
      } finally { await journey.close(); }
    });

    await check('QR creative entry keeps a dark native heading focus and reaches the local file selector', async () => {
      const original = page.viewportSize();
      try {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
          await assertCreativeEntry(page, 'Creative entry reduced-motion ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
      }
    });

    await check('Creative Studio keeps keyboard focus and previews a local image', async () => {
      const input = page.locator('#creative-preview-file');
      const studio = page.locator('section[aria-labelledby="creative-preview-title"]');
      const preview = studio.getByAltText('Vista previa de la creatividad seleccionada');
      const status = studio.getByRole('status');
      const complete = studio.getByRole('button', { name: 'Mostrar completa', exact: true });
      const fill = studio.getByRole('button', { name: 'Llenar pantalla' });
      const assertFitUnavailable = async () => {
        for (const control of [complete, fill]) {
          assert.equal(await control.isDisabled(), true, 'Framing requires a selected creative');
          assert.equal(await control.getAttribute('aria-pressed'), 'false');
        }
      };
      await input.scrollIntoViewIfNeeded();
      await assertFitUnavailable();
      const fixture = {
        name: 'fixture.png',
        mimeType: 'image/png',
        buffer: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f87f95e13f00077f02d4680bdf0b0000000049454e44ae426082', 'hex'),
      };
      await input.setInputFiles(fixture);
      await page.waitForFunction(() => {
        const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
        return image && image.complete && image.naturalWidth > 0;
      });
      assert.match(await status.innerText(), /Archivo seleccionado/);
      assert.equal(await complete.isEnabled(), true);
      assert.equal(await fill.isEnabled(), true);
      const assertCreativePalette = async (active, inactive) => {
        const palette = await active.evaluate(element => {
          const style = getComputedStyle(element);
          return { background: style.backgroundColor, border: style.borderTopColor,
            color: style.color, shadow: style.boxShadow };
        });
        assert.equal(await active.getAttribute('aria-pressed'), 'true');
        assert.equal(await inactive.getAttribute('aria-pressed'), 'false');
        assert.equal(palette.background, 'rgb(255, 212, 0)');
        assert.equal(palette.border, 'rgb(23, 23, 23)');
        assert.equal(palette.color, 'rgb(23, 23, 23)');
        assert.notEqual(palette.shadow, 'none');
      };
      await assertCreativePalette(complete, fill);
      await fill.focus();
      await fill.press('Enter');
      assert.equal(await fill.getAttribute('aria-pressed'), 'true');
      assert.equal(await preview.evaluate(image => getComputedStyle(image).objectFit), 'cover');
      await assertCreativePalette(fill, complete);
      await complete.focus();
      await complete.press('Enter');
      await assertCreativePalette(complete, fill);
      assert.equal(await preview.evaluate(image => getComputedStyle(image).objectFit), 'contain');
      const originalViewport = page.viewportSize();
      const cabin = studio.locator('[data-creative-cabin]');
      try {
        for (const width of [320, 390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await cabin.scrollIntoViewIfNeeded();
          const rendition = width <= 960 ? 'mobile' : 'desktop';
          await page.waitForFunction(expected => {
            const plate = document.querySelector('[data-creative-cabin]');
            const photo = plate?.querySelector('picture img');
            return plate?.dataset.creativeRendition === expected &&
              photo?.complete && photo.naturalWidth > 0 &&
              getComputedStyle(photo).visibility === 'visible';
          }, rendition);
          const geometry = await cabin.evaluate(plate => {
            const screen = plate.querySelector('[data-creative-screen]');
            const photo = plate.querySelector('picture img');
            const image = screen.querySelector('img');
            const p = plate.getBoundingClientRect(), a = screen.getBoundingClientRect();
            const m = image.getBoundingClientRect();
            return { source: photo.currentSrc, ratio: p.width / p.height,
              aligned: [(a.left-p.left)/p.width, (a.top-p.top)/p.height, a.width/p.width, a.height/p.height],
              screen: { width: a.width, height: a.height },
              media: { width: m.width, height: m.height, left: m.left-a.left, top: m.top-a.top },
              mediaFits: Math.abs(m.width-a.width) < 1 && Math.abs(m.height-a.height) < 1 &&
                Math.abs(m.left-a.left) < 1 && Math.abs(m.top-a.top) < 1,
              local: image.src.startsWith('blob:'), previews: plate.querySelectorAll('[data-creative-screen] img').length };
          });
          const expected = rendition === 'mobile' ? [.2044444444,.1844444444,.4766666667,.29]
            : [.4453665284,.1721991701,.2966804979,.270746888];
          assert.ok(geometry.source.endsWith('/tad-cabin-' + rendition + '-v3.webp'));
          assert.ok(Math.abs(geometry.ratio - (rendition === 'mobile' ? 1 : 1.5)) < .01);
          for (let index = 0; index < 4; index++) {
            assert.ok(Math.abs(geometry.aligned[index] - expected[index]) < .005,
              'Creative photo overlay alignment at ' + width + ': ' + JSON.stringify(geometry));
          }
          assert.ok(geometry.mediaFits && geometry.local && geometry.previews === 1,
            'Single local creative must exactly fill its screen box at ' + width + ': ' + JSON.stringify(geometry));
          await assertNoHorizontalOverflow(page, 'Photographic creative ' + width);
          if (screenshots) await cabin.screenshot({
            path: path.join(screenshots, 'advertiser-creative-photo-' + width + '.png'),
          });
        }
      } finally {
        await page.setViewportSize(originalViewport);
      }
      await fill.click();
      assert.equal(await fill.getAttribute('aria-pressed'), 'true');
      const remove = studio.getByRole('button', { name: 'Quitar', exact: true });
      assert.ok((await remove.boundingBox()).height >= 44, 'Remove control touch target');
      await remove.focus();
      await remove.press('Enter');
      await preview.waitFor({ state: 'detached' });
      assert.equal(await input.evaluate(element => element === document.activeElement), true, 'Return focus to the file picker');
      assert.equal(await input.inputValue(), '');
      assert.match(await status.innerText(), /Ningún archivo seleccionado/);
      await assertFitUnavailable();
      await input.setInputFiles(fixture);
      await preview.waitFor({ state: 'visible' });
      assert.equal(await complete.isEnabled(), true);
      assert.equal(await fill.isEnabled(), true);
      await assertCreativePalette(complete, fill);
      await input.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid') });
      await preview.waitFor({ state: 'detached' });
      await assertFitUnavailable();
      assert.match(await studio.getByRole('alert').innerText(), /Formato no admitido/);
      await assertNoHorizontalOverflow(page, 'Advertiser after creative removal');
    });


    await check('Creative Studio preserves playable local video and restores calibrated photo after removal', async () => {
      const studio = page.locator('section[aria-labelledby="creative-preview-title"]');
      const input = studio.locator('#creative-preview-file');
      const cabin = studio.locator('[data-creative-cabin]');
      const video = cabin.locator('video');
      const photo = cabin.locator('picture img');
      const screen = cabin.locator('[data-creative-screen]');
      const contain = studio.getByRole('button', { name: 'Mostrar completa', exact: true });
      const cover = studio.getByRole('button', { name: 'Llenar pantalla', exact: true });
      const original = page.viewportSize();
      // Synthetic 1-second 32x24 yellow VP8 WebM, generated offline with FFmpeg.
      const fixture = { name: 'fixture.webm', mimeType: 'video/webm',
        buffer: Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJdEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggJH7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIATsv2VbKHr6cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgSC6gRiagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIATsv2VbKHr5nyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QJ7ngQCjvYEAAIDQAgCdASogABgAAEcIhYWIhYSIAgICdaoD+AIIIQg9AP7/E0t//F8X8XxfxfF/8Xxf/PTNeYP8LACjlYEAyACxAQABEBAAGAAYWC/0AAhwAKOVgQGQALEBAAEQEAAYABhYL/QACHAAo5WBAlgAsQEAARAQABgAGFgv9AAIcACjlYEDIACxAQABEBAAGAAYWC/0AAhwABxTu2uRu4+zgQC3iveBAfGCAaPwgQM=', 'base64') };
      try {
        await page.setViewportSize({ width: 961, height: 844 });
        await input.scrollIntoViewIfNeeded();
        await input.setInputFiles(fixture);
        await page.waitForFunction(() => {
          const v = document.querySelector('[data-creative-screen] video');
          return v && v.readyState >= 2 && v.videoWidth === 32 && v.videoHeight === 24;
        });
        const source = await video.evaluate(v => v.currentSrc);
        assert.ok(source.startsWith('blob:'), 'Video must remain local');
        await video.evaluate(async v => { v.muted = true; await v.play(); });
        await page.waitForFunction(() => {
          const v = document.querySelector('[data-creative-screen] video');
          return v && v.currentTime > 0;
        });
        await video.evaluate(v => v.pause());
        await cover.click();
        for (const width of [961, 960, 390, 961]) {
          await page.setViewportSize({ width, height: 844 });
          await cabin.scrollIntoViewIfNeeded();
          assert.equal(await cabin.getAttribute('data-creative-media'), 'video');
          assert.equal(await video.count(), 1);
          assert.equal(await photo.evaluate(img => getComputedStyle(img).visibility), 'hidden');
          const state = await video.evaluate(v => ({ src: v.currentSrc, controls: v.controls,
            playsInline: v.playsInline, time: v.currentTime, fit: getComputedStyle(v).objectFit,
            width: v.getBoundingClientRect().width, height: v.getBoundingClientRect().height }));
          assert.equal(state.src, source);
          assert.ok(state.controls && state.playsInline && state.time > 0);
          assert.equal(state.fit, 'cover');
          assert.ok(state.width > 0 && state.height > 0);
          assert.equal(await screen.evaluate(el => getComputedStyle(el).position), 'relative');
          await assertNoHorizontalOverflow(page, 'Creative video ' + width);
        }
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await video.waitFor({ state: 'detached' });
        assert.equal(await input.evaluate(el => el === document.activeElement), true);
        for (const width of [961, 960, 961]) {
          await page.setViewportSize({ width, height: 844 });
          await cabin.scrollIntoViewIfNeeded();
          const rendition = width <= 960 ? 'mobile' : 'desktop';
          await page.waitForFunction(expected => {
            const plate = document.querySelector('[data-creative-cabin]');
            const img = plate.querySelector('picture img');
            return plate.dataset.creativeRendition === expected && img.complete &&
              img.naturalWidth > 0 && getComputedStyle(img).visibility === 'visible';
          }, rendition);
          assert.equal(await cabin.getAttribute('data-creative-media'), 'empty');
          assert.equal(await contain.isDisabled(), true);
          assert.equal(await cover.isDisabled(), true);
          const geometry = await cabin.evaluate(plate => {
            const p = plate.getBoundingClientRect();
            const a = plate.querySelector('[data-creative-screen]').getBoundingClientRect();
            return [(a.left-p.left)/p.width, (a.top-p.top)/p.height, a.width/p.width, a.height/p.height];
          });
          const expected = rendition === 'mobile' ? [.2044444444,.1844444444,.4766666667,.29]
            : [.4453665284,.1721991701,.2966804979,.270746888];
          for (let i = 0; i < 4; i++) assert.ok(Math.abs(geometry[i]-expected[i]) < .005,
            'Restored photo geometry at ' + width + ': ' + JSON.stringify(geometry));
        }

        // Real 4098x16 VP8 WebM generated offline with FFmpeg.
        const oversizedVideo = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJWEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEkTbuMU6uEHFO7a1OsggJA7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAj0AAAAAAABZUrmvJrgEAAAAAAABA14EBc8WImvRJx1jrziicgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4Q7msoA4JGwghACuoEQmoECVbCEVbmBARJUw2f7c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz1mPAi2PFiJr0ScdY684oZ8ihRaOHRU5DT0RFUkSHlExhdmM2MS4xOS4xMDEgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUCW54EAo0CQgQAAgNAPAJ0BKgIQEAAFBwiFhYiZhIgbggAGFgT3BoFkn2vbmyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eyc4eQD+8qEAHFO7a5G7j7OBALeK94EB8YIBpPCBAw==', 'base64');
        assert.equal(oversizedVideo.length, 646);
        const assertResolutionRejected = async () => {
          await studio.getByRole('alert').waitFor({ state: 'visible' });
          assert.match(await studio.getByRole('alert').innerText(), /video supera el límite de resolución/);
          await video.waitFor({ state: 'detached' });
          assert.equal(await cabin.getAttribute('data-creative-media'), 'empty');
          assert.equal(await contain.isDisabled(), true);
          assert.equal(await cover.isDisabled(), true);
        };
        await input.setInputFiles({ name: 'wide.webm', mimeType: 'video/webm', buffer: oversizedVideo });
        await assertResolutionRejected();
        await input.setInputFiles(fixture);
        await page.waitForFunction(() => {
          const v = document.querySelector('[data-creative-screen] video');
          return v && v.readyState >= 2 && v.videoWidth === 32 && v.videoHeight === 24;
        });
        assert.equal(await studio.getByRole('alert').count(), 0);
        // Simulated intrinsic resize above area budget but below edge budget.
        await video.evaluate(v => {
          Object.defineProperties(v, {
            videoWidth: { configurable: true, value: 3000 },
            videoHeight: { configurable: true, value: 3000 },
          });
          v.dispatchEvent(new Event('resize'));
        });
        await assertResolutionRejected();
        await input.setInputFiles(fixture);
        await page.waitForFunction(() => {
          const v = document.querySelector('[data-creative-screen] video');
          return v && v.readyState >= 2 && v.videoWidth === 32 && v.videoHeight === 24;
        });
        assert.equal(await studio.getByRole('alert').count(), 0);
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await video.waitFor({ state: 'detached' });

        // Accepted MIME with broken bytes must recover, not leave a broken player.
        await input.setInputFiles({ name: 'broken.webm', mimeType: 'video/webm', buffer: Buffer.from('not a video') });
        await studio.getByRole('alert').waitFor({ state: 'visible' });
        assert.match(await studio.getByRole('alert').innerText(), /no pudo reproducir este video/);
        await video.waitFor({ state: 'detached' });
        assert.equal(await cabin.getAttribute('data-creative-media'), 'empty');
        assert.equal(await contain.isDisabled(), true);
        assert.equal(await cover.isDisabled(), true);
      } finally {
        if (await studio.getByRole('button', { name: 'Quitar', exact: true }).count())
          await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await page.setViewportSize(original);
      }
    });


    await check('Creative Studio releases every allocated local URL, including batched selections', async () => {
      const studio = page.locator('section[aria-labelledby="creative-preview-title"]');
      const input = studio.locator('#creative-preview-file');
      const preview = studio.getByAltText('Vista previa de la creatividad seleccionada');
      const png = '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f87f95e13f00077f02d4680bdf0b0000000049454e44ae426082';
      await input.scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        const create = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        const allocated = new Set();
        const live = new Set();
        let duplicateRevocations = 0;
        URL.createObjectURL = function (file) {
          const url = create.call(URL, file);
          allocated.add(url);
          live.add(url);
          return url;
        };
        URL.revokeObjectURL = function (url) {
          if (allocated.has(url) && !live.delete(url)) duplicateRevocations++;
          return revoke.call(URL, url);
        };
        window.__creativeUrlFixture = {
          counts: () => ({ allocated: allocated.size, live: live.size, duplicateRevocations }),
          restore: () => { URL.createObjectURL = create; URL.revokeObjectURL = revoke; },
        };
      });
      const counts = () => page.evaluate(() => window.__creativeUrlFixture.counts());
      try {
        // Native change events in one JS task can be batched by React.
        await input.evaluate((element, hex) => {
          const bytes = Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
          for (const name of ['first.png', 'second.png', 'third.png']) {
            const transfer = new DataTransfer();
            transfer.items.add(new File([bytes], name, { type: 'image/png' }));
            element.files = transfer.files;
            element.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }, png);
        await page.waitForFunction(() => {
          const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
          return image && image.complete && image.naturalWidth > 0;
        });
        const selected = await counts();
        assert.ok(selected.allocated >= 1 && selected.allocated <= 3,
          'Only committed selections may allocate URLs');
        assert.equal(selected.live, 1);
        assert.equal(selected.duplicateRevocations, 0);
        assert.equal(await studio.getByText('third.png', { exact: true }).count(), 1);
        await input.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('bad image') });
        await studio.getByRole('alert').waitFor({ state: 'visible' });
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: selected.allocated + 1, live: 0, duplicateRevocations: 0 });
        await input.setInputFiles({ name: 'valid.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
        await preview.waitFor({ state: 'visible' });
        assert.deepEqual(await counts(), { allocated: selected.allocated + 2, live: 1, duplicateRevocations: 0 });
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: selected.allocated + 2, live: 0, duplicateRevocations: 0 });
        // Construct real Files in the browser: no large fixture in git or transfer
        // through Playwright. The exact-limit PNG has a valid 1px image plus padding.
        const limit = 30 * 1024 * 1024;
        const selectSizedImage = async (size, name) => {
          const actualSize = await input.evaluate((element, { size, name, hex }) => {
            const image = Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
            const parts = size === 0 ? [] : [image, new Uint8Array(size - image.length)];
            const file = new File(parts, name, { type: 'image/png' });
            const transfer = new DataTransfer();
            transfer.items.add(file);
            element.files = transfer.files;
            element.dispatchEvent(new Event('change', { bubbles: true }));
            return file.size;
          }, { size, name, hex: png });
          assert.equal(actualSize, size);
        };
        const assertSizeRejected = async (allocated) => {
          await studio.getByRole('alert').waitFor({ state: 'visible' });
          assert.match(await studio.getByRole('alert').innerText(), /hasta 30 MB que no esté vacío/);
          await preview.waitFor({ state: 'detached' });
          await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
          assert.deepEqual(await counts(), { allocated, live: 0, duplicateRevocations: 0 });
          assert.equal(await input.inputValue(), '');
          for (const name of ['Mostrar completa', 'Llenar pantalla']) {
            assert.equal(await studio.getByRole('button', { name, exact: true }).isDisabled(), true);
          }
        };
        const assertDecoded = async () => {
          await page.waitForFunction(() => {
            const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
            return image && image.complete && image.naturalWidth === 1 && image.naturalHeight === 1;
          });
          assert.equal(await studio.getByRole('alert').count(), 0);
        };
        const baseline = (await counts()).allocated;
        await selectSizedImage(limit, 'exact-limit.png');
        await assertDecoded();
        assert.deepEqual(await counts(), { allocated: baseline + 1, live: 1, duplicateRevocations: 0 });
        await selectSizedImage(limit + 1, 'over-limit.png');
        await assertSizeRejected(baseline + 1);
        await input.setInputFiles({ name: 'recovery.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
        await assertDecoded();
        assert.deepEqual(await counts(), { allocated: baseline + 2, live: 1, duplicateRevocations: 0 });
        await selectSizedImage(0, 'empty.png');
        await assertSizeRejected(baseline + 2);

        // A real PNG signature and IHDR with excessive declared dimensions.
        // Header-only fixture: must reject before allocating a decoding URL.
        // Deliberately use a different accepted MIME to verify signature detection.
        const largeHeader = Buffer.from(png, 'hex').subarray(0, 24);
        largeHeader.writeUInt32BE(4001, 16);
        largeHeader.writeUInt32BE(4000, 20);
        await input.setInputFiles({ name: 'large.jpg', mimeType: 'image/jpeg', buffer: largeHeader });
        await studio.getByRole('alert').waitFor({ state: 'visible' });
        assert.match(await studio.getByRole('alert').innerText(), /PNG supera el límite de 16 megapíxeles/);
        await preview.waitFor({ state: 'detached' });
        assert.deepEqual(await counts(), { allocated: baseline + 2, live: 0, duplicateRevocations: 0 });
        assert.equal(await input.inputValue(), '');
        await input.setInputFiles({ name: 'recovery.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
        await assertDecoded();
        assert.deepEqual(await counts(), { allocated: baseline + 3, live: 1, duplicateRevocations: 0 });
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: baseline + 3, live: 0, duplicateRevocations: 0 });
        // Tiny valid 2x3 fixtures generated offline with Pillow/libwebp.
        const webpFixtures = [
          ['VP8', '524946463c000000574542505650382030000000d001009d012a0200030001402625a00274ba01f80003b000fef746afff35dbe6bb7cd76ff9aedffc94d7f8dba9000000'],
          ['VP8L', '524946461c000000574542505650384c100000002f018000000750eafe47ff0311d1ff00'],
          ['VP8X', '524946465e00000057454250565038580a00000010000000010000020000414c50480700000000808080808080005650382030000000d001009d012a0200030001402625a00274ba01f80003b000fef746afff35dbe6bb7cd76ff9aedffc94d7f8dba9000000'],
        ];
        let expectedAllocated = baseline + 3;
        for (const [kind, hex] of webpFixtures) {
          const bytes = Buffer.from(hex, 'hex');
          const oversized = Buffer.from(bytes);
          // Mutate declared dimensions only; rejection must precede decoding.
          if (kind === 'VP8') {
            oversized.writeUInt16LE(4001, 26);
            oversized.writeUInt16LE(4000, 28);
          } else if (kind === 'VP8L') {
            oversized.writeUInt32LE(4000 | (3999 << 14), 21);
          } else {
            oversized.writeUIntLE(4000, 24, 3);
            oversized.writeUIntLE(3999, 27, 3);
          }
          await input.setInputFiles({ name: 'oversized-' + kind + '.png', mimeType: 'image/png', buffer: oversized });
          await studio.getByRole('alert').waitFor({ state: 'visible' });
          assert.match(await studio.getByRole('alert').innerText(), /WebP supera el límite de 16 megapíxeles/);
          await preview.waitFor({ state: 'detached' });
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
          await input.setInputFiles({ name: kind + '.webp', mimeType: 'image/webp', buffer: bytes });
          await page.waitForFunction(() => {
            const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
            return image && image.complete && image.naturalWidth === 2 && image.naturalHeight === 3;
          });
          expectedAllocated++;
          assert.equal(await studio.getByRole('alert').count(), 0);
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 1, duplicateRevocations: 0 });
          await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
          await preview.waitFor({ state: 'detached' });
          await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
        }
        // Real 2x3 baseline and progressive/EXIF JPEGs generated with Pillow.
        const jpegFixtures = [
          ['baseline', 89, '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAADAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z'],
          ['progressive-exif', 125, '/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAEAAAAAAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wgALCAADAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oACAEBAAAAEH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q=='],
        ];
        for (const [kind, frameOffset, base64] of jpegFixtures) {
          const original = Buffer.from(base64, 'base64');
          assert.equal(original[frameOffset], 0xff);
          assert.equal(original[frameOffset + 1], kind === 'baseline' ? 0xc0 : 0xc2);
          // Skip a substantial APP segment, not its embedded marker-like bytes.
          const app = Buffer.alloc(50_004);
          app.writeUInt16BE(0xffef, 0);
          app.writeUInt16BE(50_002, 2);
          app.writeUInt16BE(0xffc0, 12);
          const bytes = Buffer.concat([original.subarray(0, 2), app, original.subarray(2)]);
          const oversized = Buffer.from(bytes);
          oversized.writeUInt16BE(4000, frameOffset + app.length + 5);
          oversized.writeUInt16BE(4001, frameOffset + app.length + 7);
          await input.setInputFiles({ name: 'oversized-' + kind + '.png', mimeType: 'image/png', buffer: oversized });
          await studio.getByRole('alert').waitFor({ state: 'visible' });
          assert.match(await studio.getByRole('alert').innerText(), /JPEG supera el límite de 16 megapíxeles/);
          await preview.waitFor({ state: 'detached' });
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
          await input.setInputFiles({ name: kind + '.jpg', mimeType: 'image/jpeg', buffer: bytes });
          await page.waitForFunction(() => {
            const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
            return image && image.complete && image.naturalWidth === 2 && image.naturalHeight === 3;
          });
          expectedAllocated++;
          assert.equal(await studio.getByRole('alert').count(), 0);
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 1, duplicateRevocations: 0 });
          await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
          await preview.waitFor({ state: 'detached' });
          await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
        }
        // Native dimensions are a fallback when the bounded JPEG prefix has no SOF.
        // Generate a real local JPEG with six APP segments before its frame header.
        const selectLongHeaderJpeg = async (width, name) => {
          await input.evaluate(async (element, { width, name }) => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = 4000;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#808080';
            ctx.fillRect(0, 0, width, 4000);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.7));
            canvas.width = canvas.height = 1;
            if (!blob) throw new Error('JPEG fixture generation failed');
            const raw = new Uint8Array(await blob.arrayBuffer());
            if (raw[0] !== 0xff || raw[1] !== 0xd8) throw new Error('JPEG signature missing');
            const app = new Uint8Array(50004);
            app.set([0xff, 0xef, 0xc3, 0x52]); // APP15 length 50002.
            const file = new File([raw.subarray(0, 2), ...Array(6).fill(app), raw.subarray(2)],
              name, { type: 'image/jpeg' });
            const transfer = new DataTransfer();
            transfer.items.add(file);
            element.files = transfer.files;
            element.dispatchEvent(new Event('change', { bubbles: true }));
          }, { width, name });
        };
        await selectLongHeaderJpeg(4001, 'long-header-over.jpg');
        expectedAllocated++;
        await studio.getByRole('alert').waitFor({ state: 'visible' });
        assert.match(await studio.getByRole('alert').innerText(), /La imagen supera el límite de 16 megapíxeles/);
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
        for (const name of ['Mostrar completa', 'Llenar pantalla']) {
          assert.equal(await studio.getByRole('button', { name, exact: true }).isDisabled(), true);
        }
        await selectLongHeaderJpeg(4000, 'long-header-limit.jpg');
        expectedAllocated++;
        await page.waitForFunction(() => {
          const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
          return image && image.complete && image.naturalWidth === 4000 && image.naturalHeight === 4000;
        });
        assert.equal(await studio.getByRole('alert').count(), 0);
        assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 1, duplicateRevocations: 0 });
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });
        // Real 2x3, two-frame APNG and WebP fixtures (red/blue, 400ms/frame).
        // Verify local preview compatibility and ownership, not animation timing.
        const animatedFixtures = [
          ['animated.png', 'image/png', '89504e470d0a1a0a0000000d4948445200000002000000030802000000368849d6000000086163544c0000000200000000f38d93700000001a6663544c00000000000000020000000300000000000000000002000500001d533a050000001349444154789c63fccfc0c0c0c0c0c4804c010014400105dd23790e0000001a6663544c00000001000000020000000300000000000000000002000500008620d0d1000000186664415400000002789c636460f8cfc0c0c0c4c0c080a000124201054c47b3be0000000049454e44ae426082'],
          ['animated.webp', 'image/webp', '524946468400000057454250565038580a00000002000000010000020000414e494d06000000000000000000414e4d4628000000000000000000010000020000900100025650384c0f0000002f018000000710fd8ffe0722a2ff0100414e4d4628000000000000000000010000020000900100005650384c0f0000002f018000000710d1fffe0722a2ff0100'],
        ];
        for (const [name, mimeType, hex] of animatedFixtures) {
          const bytes = Buffer.from(hex, 'hex');
          await input.setInputFiles({ name, mimeType, buffer: bytes });
          await page.waitForFunction(() => {
            const image = document.querySelector('img[alt="Vista previa de la creatividad seleccionada"]');
            return image && image.complete && image.naturalWidth === 2 && image.naturalHeight === 3;
          });
          expectedAllocated++;
          assert.equal(await studio.getByRole('alert').count(), 0);
          assert.equal(await studio.getByText(name, { exact: true }).count(), 1);
          assert.equal(await preview.evaluate(image => image.currentSrc.startsWith('blob:')), true);
          assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 1, duplicateRevocations: 0 });
          const fill = studio.getByRole('button', { name: 'Llenar pantalla', exact: true });
          await fill.click();
          assert.equal(await preview.evaluate(image => getComputedStyle(image).objectFit), 'cover');
        }
        // The second animation replaced the first. A normal image must replace
        // it too, reset framing, and release the superseded URL.
        await input.setInputFiles({ name: 'after-animation.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
        await assertDecoded();
        expectedAllocated++;
        assert.equal(await preview.evaluate(image => getComputedStyle(image).objectFit), 'contain');
        assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 1, duplicateRevocations: 0 });
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: expectedAllocated, live: 0, duplicateRevocations: 0 });

        // Hold only the initial header read of this named local fixture.
        // The existing selection must be visible and cancellable before a URL exists.
        const pendingBaseline = expectedAllocated;
        await page.evaluate(() => {
          const slice = Blob.prototype.slice;
          let release;
          const gate = new Promise(resolve => { release = resolve; });
          let started = false;
          let completion;
          Blob.prototype.slice = function (...args) {
            const part = slice.apply(this, args);
            if (!(this instanceof File) || this.name !== 'pending.png' ||
                args[0] !== 0 || args[1] !== 30) return part;
            const read = part.arrayBuffer.bind(part);
            part.arrayBuffer = () => {
              started = true;
              completion = gate.then(read);
              return completion;
            };
            return part;
          };
          window.__creativeReadFixture = {
            started: () => started,
            finish: async () => { release(); await completion; },
            restore: () => { release(); Blob.prototype.slice = slice; },
          };
        });
        try {
          await input.setInputFiles({ name: 'pending.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
          await page.waitForFunction(() => window.__creativeReadFixture.started());
          const status = studio.getByRole('status');
          assert.equal(await status.innerText(), 'Preparando vista previa.');
          assert.equal(await studio.getByText('pending.png', { exact: true }).count(), 1);
          assert.equal(await preview.count(), 0);
          assert.deepEqual(await counts(), { allocated: pendingBaseline, live: 0, duplicateRevocations: 0 });
          for (const name of ['Mostrar completa', 'Llenar pantalla']) {
            const control = studio.getByRole('button', { name, exact: true });
            assert.equal(await control.isDisabled(), true);
            assert.equal(await control.getAttribute('aria-pressed'), 'false');
          }
          const remove = studio.getByRole('button', { name: 'Quitar', exact: true });
          await remove.focus();
          await remove.press('Enter');
          assert.equal(await input.evaluate(el => el === document.activeElement), true);
          await remove.waitFor({ state: 'detached' });
          assert.equal(await status.innerText(), 'Ningún archivo seleccionado.');
          await page.evaluate(async () => {
            await window.__creativeReadFixture.finish();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          assert.equal(await preview.count(), 0);
          assert.equal(await studio.getByRole('alert').count(), 0);
          assert.deepEqual(await counts(), { allocated: pendingBaseline, live: 0, duplicateRevocations: 0 });
        } finally {
          await page.evaluate(() => {
            window.__creativeReadFixture.restore();
            delete window.__creativeReadFixture;
          });
        }
        await input.setInputFiles({ name: 'after-cancel.png', mimeType: 'image/png', buffer: Buffer.from(png, 'hex') });
        await assertDecoded();
        assert.equal(await studio.getByRole('status').innerText(), 'Archivo seleccionado.');
        assert.deepEqual(await counts(), { allocated: pendingBaseline + 1, live: 1, duplicateRevocations: 0 });
        await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await preview.waitFor({ state: 'detached' });
        await page.waitForFunction(() => window.__creativeUrlFixture.counts().live === 0);
        assert.deepEqual(await counts(), { allocated: pendingBaseline + 1, live: 0, duplicateRevocations: 0 });
      } finally {
        if (await studio.getByRole('button', { name: 'Quitar', exact: true }).count())
          await studio.getByRole('button', { name: 'Quitar', exact: true }).click();
        await page.evaluate(() => {
          window.__creativeUrlFixture.restore();
          delete window.__creativeUrlFixture;
        });
      }
    });

    await check('Advertiser campaign calculator shares screen/month pricing and optional production', async () => {
      const screens = panel.getByLabel('Pantallas del ejemplo');
      const months = panel.getByLabel('Duración');
      const production = panel.getByRole('checkbox', { name: /producción creativa opcional/i });
      assert.equal(await screens.getAttribute('max'), '15');
      assert.equal(await months.getAttribute('max'), '12');
      assert.equal(await production.isChecked(), false);
      const terms = panel.locator('.landing-preview > .landing-disclaimer');
      const conditions = panel.getByRole('complementary', { name: 'Cómo interpretar esta estimación' });
      assert.equal(await terms.count(), 1);
      assert.equal(await terms.isVisible(), true);
      const namedSubtotal = panel.getByRole('status', {
        name: 'Subtotal ilustrativo · impuestos no incluidos', exact: true,
      });
      assert.equal(await namedSubtotal.count(), 1);
      assert.equal(await namedSubtotal.getAttribute('id'), 'budget-total');
      assert.equal(await namedSubtotal.getAttribute('aria-describedby'), 'budget-total-notice');
      assert.equal(await terms.getAttribute('id'), 'budget-total-notice');
      assert.equal(await screens.getAttribute('aria-valuetext'), '3 pantallas');
      assert.equal(await months.getAttribute('aria-valuetext'), '2 meses');
      assert.equal(await conditions.isVisible(), true);
      assert.match((await terms.innerText()).replace(/\s+/g, ' '),
        /No sustituyen las tarifas aprobadas, no son una cotización, no reservan inventario ni garantizan alcance\./);
      assert.match((await conditions.innerText()).replace(/\s+/g, ' '),
        /Los impuestos y la disponibilidad se confirman antes de contratar\. La producción creativa es opcional y empieza desactivada\./);
      assert.ok(await terms.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 13));
      assert.ok(await terms.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#campaign-next')) & Node.DOCUMENT_POSITION_FOLLOWING)),
        'Commercial boundaries remain visible before the result CTA');
      const productionPalette = async () => production.evaluate(input => {
        const style = getComputedStyle(input.closest('label'));
        return { background: style.backgroundColor, border: style.borderTopColor,
          shadow: style.boxShadow };
      });
      assert.equal((await productionPalette()).background, 'rgb(245, 245, 245)');
      assert.equal((await productionPalette()).border, 'rgb(115, 115, 115)');
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 15000);
      await production.check();
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 17500);
      const selectedPalette = await productionPalette();
      assert.equal(selectedPalette.background, 'rgb(255, 212, 0)');
      assert.equal(selectedPalette.border, 'rgb(23, 23, 23)');
      assert.notEqual(selectedPalette.shadow, 'none');
      await production.uncheck();
      assert.equal((await productionPalette()).background, 'rgb(245, 245, 245)');
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 15000);
      assert.equal(await conditions.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(245, 245, 245)');
      assert.equal(await terms.evaluate(el => getComputedStyle(el).color), 'rgb(82, 82, 82)');
      await pressRange(screens, 'End', 15);
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 75000);
      await pressRange(months, 'Home', 1);
      assert.equal(await months.getAttribute('aria-valuetext'), '1 mes');
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 37500);
      await pressRange(screens, 'Home', 1);
      assert.equal(await screens.getAttribute('aria-valuetext'), '1 pantalla');
      assert.equal(amount(await namedSubtotal.innerText()), 2500);
      await pressRange(screens, 'End', 15);
      assert.equal(amount(await namedSubtotal.innerText()), 37500);
      const city = panel.getByLabel('Ciudad del ejemplo');
      await city.selectOption('stgo');
      assert.equal(await city.inputValue(), 'stgo');
      const objective = panel.getByLabel('Objetivo de comunicación');
      await objective.selectOption('local');
      assert.equal(await objective.inputValue(), 'local');
      assert.match(await panel.innerText(), /benchmarks internacionales/i);
    });

    await check('Advertiser editorial reading scale remains readable across narrow and wide screens', async () => {
      await assertEditorialReadingScale(page, [
        '.landing-steps p',
        '#preguntas details > p',
        '#motion-story article > p',
      ], 'Advertiser');
    });

    await check('Measurement education and contextual FAQ are accessible', async () => {
      assert.equal(await page.locator('#medicion article').count(), 3);
      const question = page.locator('#preguntas summary').first();
      await question.focus();
      await question.press('Enter');
      assert.equal(await question.evaluate(element => element.parentElement.open), true);
      assert.equal(await page.locator('input[type="password"], input[type="email"], input[type="tel"]').count(), 0,
        'Public demo must not collect identity or banking information.');
      await assertAdvertiserLinks(page);
    });

    await check('Real consent helper gates accurate city, objective and production events with deduplication', async () => {
      await page.evaluate(() => {
        window.__landingEvents = [];
        // Replace the transport only. Application handlers and the real shared
        // consent helper still decide whether/what to send on every interaction.
        window.umami = { track: callback => window.__landingEvents.push(callback({
          url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
        })) };
      });
      const city = panel.getByLabel('Ciudad del ejemplo');
      const objective = panel.getByLabel('Objetivo de comunicación');
      const production = panel.getByRole('checkbox', { name: /producción creativa opcional/i });
      const screens = panel.getByLabel('Pantallas del ejemplo');
      const months = panel.getByLabel('Duración');
      const journeyCta = page.locator('#como-funciona').getByRole('link', { name: 'Simula tu presupuesto', exact: true });
      assert.equal(await journeyCta.getAttribute('href'), '#experiencia');
      const studio = page.locator('section[aria-labelledby="creative-preview-title"]');
      const studioCta = studio.getByRole('link', { name: 'Calcular mi campaña', exact: true });
      assert.equal(await studioCta.getAttribute('href'), '#experiencia');
      const qr = page.locator('#interaccion-qr');
      const qrCta = qr.getByRole('link', { name: 'Simula tu campaña', exact: true });
      assert.equal(await qrCta.getAttribute('href'), '#experiencia');
      const qrCreative = qr.getByRole('link', { name: 'Prueba tu propio anuncio', exact: true });
      assert.equal(await qrCreative.getAttribute('href'), '#creative-preview-title');
      const cinematicCta = page.locator('#motion-story').getByRole('link', { name: 'Ver la interacción QR', exact: true });
      assert.equal(await cinematicCta.count(), 1);
      assert.equal(await cinematicCta.getAttribute('href'), '#interaccion-qr');
      const readCtaEvents = () => page.evaluate(() => window.__landingEvents.filter(event => event.name === 'cta_clicked'));
      const readBudgetEvents = () => page.evaluate(() => window.__landingEvents.filter(event => event.name === 'budget_demo_used'));
      const readEngagement = () => page.evaluate(() => window.__landingEvents.filter(event => event.name === 'simulator_engaged'));
      const readStoryEvents = () => page.evaluate(() => window.__landingEvents.filter(event => event.name === 'story_step_viewed'));
      const storySteps = page.locator('#recorrido-campana button[aria-pressed]');
      assert.equal(await storySteps.count(), 4);
      await storySteps.nth(0).press('Enter');
      await storySteps.nth(1).press('Enter');
      assert.equal(await storySteps.nth(1).getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await readStoryEvents(), [], 'Story changes without consent remain silent');
      const state = async () => ({ role: 'advertiser', city: await city.inputValue(), objective: await objective.inputValue(),
        screens: Number(await screens.inputValue()), months: Number(await months.inputValue()),
        includeProduction: await production.isChecked() });
      const oneEvent = async action => {
        const before = (await readBudgetEvents()).length;
        await action();
        const events = await readBudgetEvents();
        assert.equal(events.length, before + 1, 'One changed preview must emit exactly one event.');
        assert.deepEqual(events.at(-1).data, await state(), 'Event must describe the committed control values.');
      };
      await city.selectOption('sd');
      await objective.selectOption('awareness');
      await production.check();
      await journeyCta.focus();
      await journeyCta.press('Enter');
      assert.equal(new URL(page.url()).hash, '#experiencia');
      await studioCta.click();
      await qrCta.click();
      assert.equal(new URL(page.url()).hash, '#experiencia');
      await qrCreative.press('Enter');
      assert.equal(new URL(page.url()).hash, '#creative-preview-title');
      await assertCinematicNext(page, 'Static narrative before analytics consent');
      assert.equal(await page.evaluate(() => window.__landingEvents.length), 0,
        'Actual control changes and all tested CTAs must remain silent before opt-in.');
      await page.getByRole('button', { name: 'Configuración de cookies', exact: true }).click();
      await page.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
      assert.deepEqual(await readStoryEvents(), [], 'Opt-in alone does not replay story changes');
      await storySteps.nth(1).press('Enter');
      assert.deepEqual(await readStoryEvents(), [], 'Active chapter does not emit again');
      for (const [index, step] of [[2, 'playback'], [3, 'report'], [0, 'campaign'], [1, 'screen']]) {
        const before = (await readStoryEvents()).length;
        await storySteps.nth(index).press('Enter');
        assert.equal(await storySteps.nth(index).getAttribute('aria-pressed'), 'true');
        const observed = await readStoryEvents();
        assert.equal(observed.length, before + 1);
        assert.deepEqual(observed.at(-1), {
          url: '/', referrer: '', title: '', name: 'story_step_viewed',
          data: { role: 'advertiser', step },
        });
      }
      assert.deepEqual(await readEngagement(), [], 'Earlier denied changes do not count');
      const unchangedScreens = await screens.inputValue();
      await screens.focus();
      await screens.press('Tab');
      await months.focus();
      await months.press('Tab');
      assert.equal(await screens.inputValue(), unchangedScreens);
      assert.deepEqual(await readBudgetEvents(), [], 'Focus and blur without changes must not create a budget event');
      assert.deepEqual(await readEngagement(), []);
      await oneEvent(() => city.selectOption('stgo'));
      const expectedEngagement = [{
        url: '/', referrer: '', title: '', name: 'simulator_engaged', data: { role: 'advertiser' },
      }];
      assert.deepEqual(await readEngagement(), expectedEngagement);
      await oneEvent(() => objective.selectOption('launch'));
      await oneEvent(() => production.uncheck());
      await oneEvent(() => pressRange(screens, 'Home', 1));
      const afterHome = (await readBudgetEvents()).length;
      await screens.press('Tab');
      await screens.focus();
      await screens.press('Home'); // Same boundary: keyup is real but state is unchanged.
      await screens.press('Tab');
      assert.equal((await readBudgetEvents()).length, afterHome,
        'Blur, Tab and a repeated boundary key must not duplicate the same preview.');
      await oneEvent(() => pressRange(months, 'ArrowRight', 2));
      assert.deepEqual(await readEngagement(), expectedEngagement, 'All later controls remain deduplicated');
      const afterMonth = (await readBudgetEvents()).length;
      await months.press('Tab');
      assert.equal((await readBudgetEvents()).length, afterMonth, 'Month blur must not duplicate its key event.');
      const ctaBefore = await page.evaluate(() => window.__landingEvents.filter(event => event.name === 'cta_clicked').length);
      await hero.locator('a[href="#experiencia"]').click();
      const heroEvents = await page.evaluate(() => window.__landingEvents);
      const ctas = heroEvents.filter(event => event.name === 'cta_clicked');
      assert.equal(ctas.length, ctaBefore + 1);
      assert.deepEqual(ctas.at(-1).data, { role: 'advertiser', destination: 'advertiser_lab', placement: 'hero' });
      const journeyBefore = (await readCtaEvents()).length;
      await journeyCta.focus();
      await journeyCta.press('Enter');
      assert.equal(new URL(page.url()).hash, '#experiencia');
      const journeyEvents = await readCtaEvents();
      assert.equal(journeyEvents.length, journeyBefore + 1, 'Journey keyboard activation emits exactly one CTA event');
      assert.deepEqual(journeyEvents.at(-1).data, { role: 'advertiser', destination: 'advertiser_lab', placement: 'campaign_journey' });
      const studioBefore = (await readCtaEvents()).length;
      await studio.locator('input[type="file"]').setInputFiles({
        name: 'fixture-private-creative.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQxkAAAAASUVORK5CYII=', 'base64'),
      });
      assert.equal((await readCtaEvents()).length, studioBefore, 'Choosing local media is not a CTA');
      await studioCta.focus();
      await studioCta.press('Enter');
      assert.equal(new URL(page.url()).hash, '#experiencia');
      const studioEvents = await readCtaEvents();
      assert.equal(studioEvents.length, studioBefore + 1, 'Studio keyboard activation emits exactly one CTA event');
      assert.deepEqual(studioEvents.at(-1).data, { role: 'advertiser', destination: 'advertiser_lab', placement: 'creative_studio' });
      assert.equal(JSON.stringify(studioEvents.at(-1)).includes('fixture-private-creative'), false);
      const qrBefore = await page.evaluate(() => window.__landingEvents.length);
      const brand = page.locator('#hero-brand-name');
      const originalBrand = await brand.inputValue();
      await brand.fill('fixture-private-qr');
      const qrVisual = qr.locator('[data-promotion]');
      if (await qrVisual.getAttribute('data-scanned') === 'true') {
        await qr.getByRole('button', { name: 'Reiniciar demostración', exact: true }).click();
      }
      await qr.getByRole('button', { name: 'Simular escaneo del QR', exact: true }).press('Enter');
      assert.equal(await qrVisual.getAttribute('data-scanned'), 'true');
      await qr.getByRole('button', { name: 'Reiniciar demostración', exact: true }).press('Enter');
      assert.equal(await qrVisual.getAttribute('data-scanned'), 'false');
      assert.equal(await page.evaluate(() => window.__landingEvents.length), qrBefore,
        'Brand editing and simulated scan/reset must not emit analytics');
      const qrCtaBefore = (await readCtaEvents()).length;
      await qrCta.focus();
      await qrCta.press('Enter');
      assert.equal(new URL(page.url()).hash, '#experiencia');
      const qrEvents = await readCtaEvents();
      assert.equal(qrEvents.length, qrCtaBefore + 1, 'QR CTA keyboard activation emits exactly one event');
      assert.deepEqual(qrEvents.at(-1).data, { role: 'advertiser', destination: 'advertiser_lab', placement: 'qr_story' });
      assert.equal(JSON.stringify(qrEvents.at(-1)).includes('fixture-private-qr'), false);
      await qrCreative.focus();
      await qrCreative.press('Enter');
      assert.equal(new URL(page.url()).hash, '#creative-preview-title');
      const creativeEvents = await readCtaEvents();
      assert.equal(creativeEvents.length, qrEvents.length + 1);
      assert.deepEqual(creativeEvents.at(-1), {
        url: '/', referrer: '', title: '', name: 'cta_clicked',
        data: { role: 'advertiser', destination: 'creative_preview', placement: 'qr_story' },
      });
      await brand.fill(originalBrand);
      const cinematicBefore = (await readCtaEvents()).length;
      await assertCinematicNext(page, 'Static narrative with analytics consent');
      const cinematicEvents = await readCtaEvents();
      assert.equal(cinematicEvents.length, cinematicBefore + 1);
      assert.deepEqual(cinematicEvents.at(-1).data, { role: 'advertiser', destination: 'campaign_qr', placement: 'cinematic_story' });
      const next = panel.locator('#campaign-next');
      assert.equal(await next.getAttribute('href'), '/advertiser/login');
      assert.equal(await next.getAttribute('aria-describedby'), 'campaign-next-hint');
      assert.match(await panel.locator('#campaign-next-hint').innerText(),
        /Registro público no disponible\. La simulación no crea ni guarda una campaña en tu cuenta\./);
      const closing = page.locator('section[aria-labelledby="final-title"]');
      assert.equal(await closing.locator('h2').innerText(), '¿Ya tienes cuenta de anunciante?');
      const finalAction = closing.locator('a.landing-button-primary');
      assert.equal(await finalAction.getAttribute('href'), '/advertiser/login');
      assert.equal(await finalAction.getAttribute('aria-describedby'), 'advertiser-final-hint');
      assert.match(await closing.locator('#advertiser-final-hint').innerText(), /El registro público no está disponible.*La simulación no reserva inventario/);
      await next.scrollIntoViewIfNeeded();
      assert.ok((await next.boundingBox()).height >= 44, 'Budget action must have a usable touch target');
      // Observe the real handler without navigating into an authenticated flow.
      await next.evaluate(element => element.addEventListener('click', event => event.preventDefault(), { once: true }));
      await next.focus();
      await next.press('Enter');
      const events = await page.evaluate(() => window.__landingEvents);
      const budgetCtas = events.filter(event => event.name === 'cta_clicked');
      const expectedCtas = [
        ['advertiser_lab', 'hero'],
        ['advertiser_lab', 'campaign_journey'],
        ['advertiser_lab', 'creative_studio'],
        ['advertiser_lab', 'qr_story'],
        ['creative_preview', 'qr_story'],
        ['campaign_qr', 'cinematic_story'],
        ['advertiser_login', 'simulator_result'],
      ].map(([destination, placement]) => ({
        url: '/', referrer: '', title: '', name: 'cta_clicked',
        data: { role: 'advertiser', destination, placement },
      }));
      assert.deepEqual(budgetCtas.slice(ctaBefore), expectedCtas,
        'Each deliberate CTA emits exactly one expected sanitized event, in order');
      assert.equal(events.some(event => /onboarding_(started|completed)/.test(event.name || '')), false);
      for (const event of events) {
        assert.equal(event.url, '/');
        assert.equal(event.referrer, '');
        assert.equal(event.title, '');
        assert.equal(Object.keys(event.data || {}).some(field =>
          /email|phone|password|token|rnc|bank|cedula/i.test(field)), false);
        assert.equal(JSON.stringify(event).includes('fixture-private'), false,
          'The real helper must discard transport URL, title and referrer fixtures.');
      }
      const previousCount = events.length;
      await page.getByRole('button', { name: 'Configuración de cookies', exact: true }).click();
      await rejectCookies(page);
      await city.selectOption('sd');
      await objective.selectOption('local');
      await production.check();
      await pressRange(screens, 'End', 15);
      await screens.press('Tab');
      await hero.locator('a[href="#experiencia"]').click();
      await next.evaluate(element => element.addEventListener('click', event => event.preventDefault(), { once: true }));
      await next.focus();
      await next.press('Enter');
      await journeyCta.click();
      await studioCta.click();
      await qrCta.click();
      assert.equal(new URL(page.url()).hash, '#experiencia');
      await qrCreative.press('Enter');
      assert.equal(new URL(page.url()).hash, '#creative-preview-title');
      await assertCinematicNext(page, 'Static narrative after analytics revocation');
      assert.equal(await page.evaluate(() => window.__landingEvents.length), previousCount, 'All CTA placements remain silent after revocation');
      await setRangeWithKeyboard(screens, 3);
      await setRangeWithKeyboard(months, 2);
      await objective.selectOption('awareness');
      await production.uncheck();
      assert.equal(amount(await panel.locator('#budget-total').innerText()), 15000);
      assert.equal(await page.evaluate(() => window.__landingEvents.length), previousCount,
        'Restoring the default preview after revocation must also remain silent.');
      assert.deepEqual(await readEngagement(), expectedEngagement);
    });

    await check('Advertiser mobile budget return preserves all selections and commercial disclosures', async () => {
      const original = page.viewportSize();
      const preview = page.locator('#experiencia .landing-preview');
      const adjust = preview.locator('a[href="#campaign-city"]');
      const next = preview.locator('#campaign-next');
      const snapshot = () => preview.evaluate(element => {
        const ids = ['campaign-city', 'campaign-objective', 'campaign-screens', 'campaign-months'];
        return {
          values: ids.map(id => element.querySelector('#' + id).value),
          production: element.querySelector('#campaign-production').checked,
          total: element.querySelector('#budget-total').textContent,
          destination: element.querySelector('#campaign-next').getAttribute('href'),
          referral: element.querySelector('#campaign-referral-status').textContent,
          hint: element.querySelector('#campaign-next-hint').textContent,
        };
      });
      try {
        await page.setViewportSize({ width: 1440, height: 844 });
        assert.equal(await adjust.count(), 1);
        assert.equal(await adjust.isVisible(), false);
        for (const width of [320, 390, 760, 761]) {
          await page.setViewportSize({ width, height: 844 });
          assert.equal(await adjust.isVisible(), width <= 760);
          if (width > 760) continue;
          const before = await snapshot();
          await adjust.scrollIntoViewIfNeeded();
          assert.ok((await adjust.boundingBox()).height >= 44);
          await adjust.press('Enter');
          await page.waitForURL(url => url.hash === '#campaign-city');
          assert.equal(await preview.locator('#campaign-city').evaluate(el => document.activeElement === el), true,
            'Native fragment focuses the city selector');
          assert.deepEqual(await snapshot(), before, 'Return link preserves budget and commercial context');
          assert.equal(await next.getAttribute('aria-describedby'), 'campaign-next-hint');
          await assertNoHorizontalOverflow(page, 'Advertiser adjust budget ' + width);
        }
      } finally {
        if (original) await page.setViewportSize(original);
        await page.evaluate(() => { document.activeElement?.blur(); history.replaceState(history.state, '', location.pathname + location.search); scrollTo(0, 0); });
      }
    });

    await check('Native mobile menu reaches simulator with keyboard and closes after navigation', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const menu = page.locator('header details.landing-mobile-menu');
      assert.equal(await menu.count(), 1, 'Mobile sections navigation must be present.');
      const summary = menu.locator('summary');
      await summary.focus();
      await summary.press('Enter');
      assert.equal(await menu.evaluate(element => element.open), true);
      await assertAdvertiserHeaderFlow(page, 'Advertiser mobile menu open');
      assert.equal(await menu.evaluate(element => element.open), true,
        'Header geometry check must preserve the open native disclosure.');
      const qrTarget = menu.locator('a[href="#interaccion-qr"]');
      const beforeDismiss = new URL(page.url()).hash;
      await qrTarget.focus();
      await page.keyboard.press('Escape');
      assert.equal(await menu.evaluate(element => element.open), false,
        'Escape closes the mobile disclosure.');
      assert.equal(await summary.evaluate(element => document.activeElement === element), true,
        'Escape returns focus to Secciones.');
      assert.equal(new URL(page.url()).hash, beforeDismiss, 'Escape does not navigate.');
      await summary.press('Enter');
      assert.equal(await menu.evaluate(element => element.open), true,
        'The same disclosure reopens by keyboard after dismissal.');
      assert.ok(await qrTarget.count(), 'Mobile navigation must expose the passenger QR section.');
      const qrHeight = await qrTarget.evaluate(element => element.getBoundingClientRect().height);
      assert.ok(qrHeight >= 44, 'QR navigation link touch target must be >=44px.');
      await qrTarget.click();
      assert.equal(new URL(page.url()).hash, '#interaccion-qr');
      assert.equal(await menu.evaluate(element => element.open), false);
      await summary.focus();
      await summary.press('Enter');
      assert.equal(await menu.evaluate(element => element.open), true);
      const target = menu.locator('a[href="#experiencia"]');
      const height = await target.evaluate(element => element.getBoundingClientRect().height);
      assert.ok(height >= 44, 'Mobile navigation link touch target must be >=44px.');
      await target.click();
      assert.equal(new URL(page.url()).hash, '#experiencia');
      assert.equal(await menu.evaluate(element => element.open), false);
      await page.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
      await assertNoHorizontalOverflow(page, 'Advertiser after mobile menu navigation');
    });

    await check('Advertiser landing fits all eight required widths', async () => {
      for (const width of VIEWPORT_WIDTHS) {
        await page.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
        await assertNoHorizontalOverflow(page, `Advertiser ${width}px`);
        await assertAdvertiserBrand(page);
        await assertAdvertiserHeaderFlow(page, `Advertiser ${width}px`);
        await assertAdvertiserProductFirst(page, `Advertiser ${width}px`);
        await assertCabinPhoto(page, `Advertiser ${width}px`);
        await assertMobileHeroViewport(page, `Advertiser reduced-motion ${width}px`, true);
        if (screenshots && width <= 430) await page.screenshot({ path: path.join(screenshots, `landing-v5-${width}-advertiser-first-viewport.png`) });
        if (screenshots) {
          // A full-page screenshot alone does not guarantee lazy images loaded.
          await assertQrEditorial(page, width, 'TU RESTAURANTE', 'VER EL MENÚ');
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await page.screenshot({ path: path.join(screenshots, `landing-v5-${width}-advertiser.png`), fullPage: true });
        }
        scrollGeometry.push(await collectScrollGeometry(page, 'reduced-motion'));
      }
    });

    await check('Observe compact-height Advertiser first viewport without changing layout', async () => {
      await observeAdvertiserCompactHeights(page, 'reduced-motion', screenshots, true);
    });

    await check('Advertiser CSS zoom200% stress preserves reflow and keyboard controls in portrait, landscape and desktop', async () => {
      await assertCssZoomReflow(page, {
        label: 'Advertiser',
        essentialSelectors: ['#hero-title', '#experiencia .landing-panel-copy h3', '#budget-total', '#campaign-city', '#campaign-objective',
          '#campaign-screens', '#campaign-months', '#campaign-production'],
        controlSelectors: ['.landing-hero-actions a[href="#experiencia"]', 'header a[href="/advertiser/login"]',
          '#campaign-city', '#campaign-objective', '#campaign-screens', '#campaign-months', '#campaign-production'],
        exerciseControls: async scenario => {
          await assertAdvertiserHeaderFlow(page, scenario);
          await assertAdvertiserProductFirst(page, scenario);
          await assertQrSteps(page, scenario);
          await assertSimulatorCreative(page, scenario);
          await recordCommercialResultReflow(page, scenario + ' before controls', commercialResultReflow, false);
          const assertNarrowPreviewFlow = async () => {
            const layout = await panel.evaluate(element => {
              const campaign = element.querySelector('.landing-campaign-panel');
              const preview = campaign.querySelector('.landing-preview');
              const heading = campaign.querySelector('.landing-panel-copy h3');
              const output = preview.querySelector('#budget-total');
              const box = node => {
                const r = node.getBoundingClientRect();
                return { left: r.left, right: r.right, content: node.scrollWidth, width: node.clientWidth };
              };
              return { campaign: box(campaign), preview: box(preview), heading: box(heading),
                output: box(output), viewport: innerWidth };
            });
            for (const [name, rect] of Object.entries({ heading: layout.heading, preview: layout.preview, output: layout.output })) {
              assert.ok(rect.left >= layout.campaign.left - 1 && rect.right <= layout.campaign.right + 1
                && rect.left >= -1 && rect.right <= layout.viewport + 1,
              scenario + ': ' + name + ' must fit within the campaign panel and viewport: ' + JSON.stringify(layout));
            }
            for (const name of ['heading', 'output']) {
              assert.ok(layout[name].content <= layout[name].width + 1,
                scenario + ': ' + name + ' content must not clip: ' + JSON.stringify(layout));
            }
            const summary = await page.locator('.landing-preview-summary').evaluate(element => {
              const entries = Array.from(element.children);
              const box = node => {
                const rect = node.getBoundingClientRect();
                return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
              };
              return { width: element.clientWidth, box: box(element), pairs: entries
                .filter((_, index) => index % 2 === 0)
                .map((label, index) => ({ label: box(label), price: box(entries[index * 2 + 1]) })) };
            });
            assert.equal(summary.pairs.length, 2, `${scenario}: keep each of the two price/label pairs.`);
            if (summary.width <= 220) {
              for (const [index, pair] of summary.pairs.entries()) {
                assert.ok(pair.price.top >= pair.label.bottom - 1,
                  `${scenario}: narrow summary price ${index + 1} must appear below its label.`);
                assert.ok(pair.price.left >= summary.box.left - 1 && pair.price.right <= summary.box.right + 1,
                  `${scenario}: narrow summary price ${index + 1} must remain inside its row.`);
                if (index > 0) assert.ok(pair.label.top >= summary.pairs[index - 1].price.bottom - 1,
                  `${scenario}: the next summary label must not overlap the preceding price.`);
              }
              const option = await page.locator('.landing-production-option').evaluate(element => {
                const text = element.querySelector('span');
                const rect = text.getBoundingClientRect();
                const card = element.getBoundingClientRect();
                return { left: rect.left, right: rect.right, cardLeft: card.left, cardRight: card.right,
                  content: text.scrollWidth, width: text.clientWidth };
              });
              assert.ok(option.left >= option.cardLeft - 1 && option.right <= option.cardRight + 1
                && option.content <= option.width + 1,
              `${scenario}: production label text must fit inside its option without clipping.`);
            }
          };
          await assertNarrowPreviewFlow();
          for (const [id, alternate] of [['campaign-city', 'stgo'], ['campaign-objective', 'launch']]) {
            const control = page.locator(`#${id}`);
            const original = await control.inputValue();
            await control.selectOption(alternate);
            assert.equal(await control.inputValue(), alternate, `${scenario}: ${id} remains usable.`);
            await control.selectOption(original);
          }
          for (const id of ['campaign-screens', 'campaign-months']) {
            const control = page.locator(`#${id}`);
            const original = Number(await control.inputValue());
            const before = amount(await page.locator('#budget-total').innerText());
            const next = original < Number(await control.getAttribute('max')) ? original + 1 : original - 1;
            await setRangeWithKeyboard(control, next);
            assert.notEqual(amount(await page.locator('#budget-total').innerText()), before,
              `${scenario}: ${id} must update the estimate.`);
            await setRangeWithKeyboard(control, original);
            assert.equal(amount(await page.locator('#budget-total').innerText()), before);
          }
          const production = page.locator('#campaign-production');
          const checked = await production.isChecked();
          const before = amount(await page.locator('#budget-total').innerText());
          await production.focus();
          await production.press('Space');
          assert.equal(await production.isChecked(), !checked);
          assert.notEqual(amount(await page.locator('#budget-total').innerText()), before);
          assert.equal(await production.evaluate(element => document.activeElement === element), true);
          await assertNarrowPreviewFlow();
          await recordCommercialResultReflow(page, scenario + ' production toggled', commercialResultReflow, false);
          await production.press('Space');
          assert.equal(await production.isChecked(), checked);
          assert.equal(amount(await page.locator('#budget-total').innerText()), before);
          assert.equal(await production.evaluate(element => document.activeElement === element), true);
          await assertNarrowPreviewFlow();
        },
        capture: screenshots ? size => page.screenshot({
          path: path.join(screenshots, `landing-v5-${size.width}x${size.height}-advertiser-css-zoom200-stress.png`),
          fullPage: true,
        }) : undefined,
      });
    });

    await check('Reduced motion suppresses nontrivial running animation', async () => {
      assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
      const moving = await page.evaluate(() => document.querySelector('main').parentElement
        .getAnimations({ subtree: true }).filter(animation => {
        const duration = animation.effect?.getComputedTiming().duration;
        return animation.playState === 'running' && typeof duration === 'number' && duration > 1;
      }).length);
      assert.equal(moving, 0);
      assert.equal(await page.evaluate(() => window.__landingAmountAnimations.length), 0,
        'Reduced motion must skip amount feedback for every preceding keyboard interaction.');
    });

    await check('Normal motion gives one 180ms amount response after a change, with no entrance animation or focus loss', async () => {
      const normal = await browser.newContext({ viewport: { width: 1440, height: 1000 },
        reducedMotion: 'no-preference', serviceWorkers: 'block' });
      const normalEvidence = evidenceCollector();
      await guardContext(normal, base, normalEvidence);
      await installAmountFeedbackProbe(normal, '#budget-total');
      const normalPage = await normal.newPage();
      recordErrors(normalPage, normalEvidence);
      try {
        const response = await normalPage.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
        assert.equal(response.status(), 200);
        await rejectCookies(normalPage);
        await assertAmountFeedback(normalPage, { outputSelector: '#budget-total',
          inputSelector: '#campaign-screens', nextValue: 4, nextAmount: 20000 });

        // The QR confirmation carries the same short feedback to the destination.
        const qrStory = normalPage.locator('#interaccion-qr');
        const qrDestinationIcon = qrStory.locator('#qr-demo-destination svg');
        const qrScanIcon = qrStory.locator('[data-qr-scan-state] svg');
        const qrScan = qrStory.getByRole('button', { name: 'Simular escaneo del QR', exact: true });
        assert.equal(await qrDestinationIcon.evaluate(el => getComputedStyle(el).animationName), 'none');
        await qrScan.focus();
        await qrScan.press('Enter');
        const feedback = await Promise.all([qrScanIcon, qrDestinationIcon].map(icon =>
          icon.evaluate(el => {
            const style = getComputedStyle(el);
            return { name: style.animationName, duration: style.animationDuration };
          })));
        assert.notEqual(feedback[0].name, 'none');
        assert.equal(feedback[1].name, feedback[0].name, 'QR feedback connects scan and destination');
        assert.deepEqual(feedback.map(item => item.duration), ['0.18s', '0.18s']);
        const qrReset = qrStory.getByRole('button', { name: 'Reiniciar demostración', exact: true });
        assert.equal(await qrReset.evaluate(el => el === document.activeElement), true);
        await qrReset.press('Enter');
        assert.equal(await qrDestinationIcon.evaluate(el => getComputedStyle(el).animationName), 'none');

        // Real scroll in both directions, not just source-level assertions.
        const motionStory = normalPage.locator('#motion-story');
        assert.equal(await motionStory.count(), 1);
        await normalPage.waitForFunction(() =>
          document.querySelector('#motion-story')?.getAttribute('data-motion-ready') === 'true');
        assert.equal(await motionStory.locator('[data-tad-stage]').count(), 3);
        const animatedCity = motionStory.locator('[data-story-selected-city]');
        const cityChoices = normalPage.locator('.landing-hero-cities');
        await cityChoices.getByText('Santiago', { exact: true }).click();
        assert.match(await animatedCity.textContent(), /CIUDAD ELEGIDA · SANTIAGO/);
        await cityChoices.getByText('Santo Domingo', { exact: true }).click();
        assert.match(await animatedCity.textContent(), /CIUDAD ELEGIDA · SANTO DOMINGO/);
        const motionOpacityAt = async (fraction, stage) => {
          await normalPage.evaluate(async ratio => {
            const element = document.querySelector('#motion-story');
            if (!element) throw new Error('Missing public scroll story.');
            document.documentElement.style.scrollBehavior = 'auto';
            const start = scrollY + element.getBoundingClientRect().top;
            const span = element.getBoundingClientRect().height - innerHeight;
            window.scrollTo(0, start + Math.max(1, span) * ratio);
            await new Promise(resolve => requestAnimationFrame(() =>
              requestAnimationFrame(resolve)));
          }, fraction);
          return normalPage.locator('[data-tad-stage="' + stage + '"]').evaluate(
            element => Number.parseFloat(getComputedStyle(element).opacity));
        };
        for (const [fraction, dominant] of [[0.07, 'taxi'], [0.52, 'tablet'], [0.92, 'report'], [0.52, 'tablet'], [0.07, 'taxi']]) {
          const opacity = await motionOpacityAt(fraction, dominant);
          assert.ok(opacity >= 0.7, dominant + ' should be the visible stage at progress ' + fraction + ': ' + opacity);
          if (dominant === 'taxi') {
            const exterior = normalPage.locator('[data-tad-stage="taxi"] picture[data-exterior-photo]');
            await exterior.locator('img[src]').waitFor({ state: 'attached' });
            await exterior.locator('img').evaluate(img => img.decode());
            await exterior.locator('img').waitFor({ state: 'visible' });
            assert.equal(await exterior.getAttribute('data-exterior-ready'), 'true');
            const fallbackVisibility = await exterior.evaluate(element => {
              const fallback = [...element.parentElement.children].filter(child => child !== element);
              const visibility = () => fallback.map(child => getComputedStyle(child).visibility);
              const decoded = visibility();
              element.removeAttribute('data-exterior-ready');
              try {
                return { decoded, pending: visibility() };
              } finally {
                element.setAttribute('data-exterior-ready', 'true');
              }
            });
            assert.deepEqual(fallbackVisibility.decoded, ['hidden', 'hidden', 'hidden']);
            assert.deepEqual(fallbackVisibility.pending, ['visible', 'visible', 'visible']);
            const photoSurface = await exterior.evaluate(element => {
              const style = getComputedStyle(element);
              const image = element.querySelector('img');
              const frame = element.getBoundingClientRect();
              const stage = element.parentElement.getBoundingClientRect();
              return { shadow: style.boxShadow, filter: style.filter,
                fit: getComputedStyle(image).objectFit,
                frameRatio: frame.width / frame.height,
                nativeRatio: image.naturalWidth / image.naturalHeight,
                insideStage: frame.left >= stage.left - 1 && frame.right <= stage.right + 1 &&
                  frame.top >= stage.top - 1 && frame.bottom <= stage.bottom + 1 };
            });
            assert.notEqual(photoSurface.shadow, 'none', 'Exterior photo has editorial depth');
            assert.equal(photoSurface.filter, 'none');
            assert.equal(photoSurface.fit, 'contain', 'Keep the complete approved taxi');
            assert.ok(Math.abs(photoSurface.frameRatio - photoSurface.nativeRatio) < 0.01,
              'Exterior frame must match the source ratio without letterboxing');
            assert.equal(photoSurface.insideStage, true, 'Exterior frame stays inside the stage');
          } else if (dominant === 'tablet') {
            await assertStoryCabin(normalPage.locator('[data-tad-stage="tablet"]'),
              'Animated cabin ' + fraction, false, 'TU MARCA');
            const cabinSurface = await motionStory.locator('[data-tad-stage="tablet"] [data-story-cabin-plate]').evaluate(element => {
              const style = getComputedStyle(element);
              return { shadow: style.boxShadow, filter: style.filter,
                transform: style.transform, fit: getComputedStyle(element.querySelector('img')).objectFit };
            });
            assert.notEqual(cabinSurface.shadow, 'none', 'Cabin plate has editorial depth');
            assert.equal(cabinSurface.filter, 'none');
            assert.equal(cabinSurface.transform, 'none', 'Keep calibrated overlay on the same plate');
            assert.equal(cabinSurface.fit, 'contain');
          } else if (dominant === 'report') {
            const report = normalPage.locator('[data-tad-stage="report"]');
            const guide = report.locator('[data-report-metrics]');
            assert.deepEqual(await guide.locator('dt').allTextContents(),
              ['Reproducciones', 'Impresiones estimadas', 'Personas alcanzadas']);
            assert.match(await report.innerText(), /SIN DATOS OPERATIVOS NI MÉTRICAS REALES/);
            const fits = await guide.evaluate(el => {
              const scene = el.closest('[data-tad-stage="report"]').getBoundingClientRect();
              const rect = el.getBoundingClientRect();
              return rect.top >= scene.top && rect.bottom <= scene.bottom &&
                rect.left >= scene.left && rect.right <= scene.right;
            });
            assert.equal(fits, true, 'Report metric guide must fit inside the cinematic scene');
          }
        }
        for (const fraction of [0.07, 0.52, 0.92]) {
          await motionOpacityAt(fraction, 'taxi');
          assert.equal(await motionStory.locator('[data-story-reveal-edge]').evaluate(el =>
            Number(getComputedStyle(el).opacity)), 0, 'No wipe edge in a settled scene');
        }
        // Camera travel is bounded, reversible and settled with the report fade.
        const cameraSamples = [];
        for (const fraction of [0.07, 0.17, 0.36, 0.44, 0.66, 0.735, 0.83, 0.735, 0.44, 0.17]) {
          await motionOpacityAt(fraction, 'taxi');
          const matrices = await motionStory.locator('[data-tad-stage]').evaluateAll(elements =>
            elements.map(element => {
              const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
              return { scale: matrix.a, x: matrix.e, y: matrix.f };
            }));
          const ease = (start, end) => {
            const t = Math.max(0, Math.min(1, (fraction - start) / (end - start)));
            return t * t * (3 - 2 * t);
          };
          const expected = [
            { scale: 1 + 0.045 * ease(0, 0.36), x: 8 * ease(0, 0.34), y: 0 },
            { scale: 0.97 + 0.03 * ease(0.26, 0.44) + 0.02 * ease(0.44, 0.66), x: 0, y: 0 },
            { scale: 1, x: 0, y: 24 * (1 - ease(0.66, 0.81)) },
          ];
          assert.equal(matrices.length, 3);
          for (const [index, actual] of matrices.entries()) {
            assert.ok(Math.abs(actual.scale - expected[index].scale) < 0.003,
              'Camera scale at ' + fraction + ': ' + JSON.stringify(actual));
            for (const axis of ['x', 'y']) {
              assert.ok(Math.abs(actual[axis] - expected[index][axis]) < 1,
                'Camera ' + axis + ' at ' + fraction + ': ' + JSON.stringify(actual));
            }
          }
          const previous = cameraSamples.find(sample => sample.fraction === fraction);
          if (previous) {
            for (const [index, actual] of matrices.entries()) {
              assert.ok(Math.abs(actual.scale - previous.matrices[index].scale) < 0.003);
              assert.ok(Math.abs(actual.x - previous.matrices[index].x) < 1);
              assert.ok(Math.abs(actual.y - previous.matrices[index].y) < 1);
            }
          }
          cameraSamples.push({ fraction, matrices });
        }
        // Complementary photo masks, then a neutral-stage handoff to the
        // report. Sample both directions, including the deliberate neutral frame.
        for (const fraction of [0.27, 0.30, 0.326, 0.35, 0.38, 0.66, 0.68, 0.69, 0.705, 0.715, 0.725, 0.735, 0.76, 0.79, 0.735, 0.715, 0.705, 0.69, 0.326, 0.27]) {
          await motionOpacityAt(fraction, 'taxi');
          const opacity = await motionStory.locator('[data-tad-stage]').evaluateAll(
            elements => elements.map(element => Number.parseFloat(getComputedStyle(element).opacity)));
          assert.equal(opacity.length, 3);
          assert.ok(opacity.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
          const edge = await motionStory.locator('[data-story-reveal-edge]').evaluate(element => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            const stage = element.parentElement;
            const taxiMask = stage.querySelector('[data-story-mask="taxi"]');
            const mask = taxiMask.getBoundingClientRect();
            return { opacity: Number(style.opacity), pointerEvents: style.pointerEvents,
              decorative: !!element.closest('[aria-hidden="true"]'),
              fraction: (rect.left + rect.width / 2 - mask.left) / mask.width,
              width: rect.width, top: rect.top - mask.top, bottom: mask.bottom - rect.bottom };
          });
          assert.equal(edge.pointerEvents, 'none');
          assert.ok(edge.decorative && edge.width <= 2.1 && edge.top >= 40 && edge.bottom >= 60);
          assert.ok(Number.isFinite(edge.opacity) && edge.opacity >= 0 && edge.opacity <= 1);
          const handoff = await motionStory.locator('[data-report-handoff]').evaluate(element => {
            const style = getComputedStyle(element);
            const label = element.firstElementChild.getBoundingClientRect();
            const stage = element.parentElement.getBoundingClientRect();
            const art = element.querySelector('[data-report-handoff-art]');
            const artRect = art.getBoundingClientRect();
            const artStyle = getComputedStyle(art);
            return { opacity: Number(style.opacity), text: element.textContent.trim(),
              pointerEvents: style.pointerEvents, decorative: !!element.closest('[aria-hidden="true"]'),
              contained: label.left >= stage.left && label.right <= stage.right &&
                label.top >= stage.top && label.bottom <= stage.bottom,
              art: { hidden: art.getAttribute('aria-hidden'), focusable: art.getAttribute('focusable'),
                pointerEvents: artStyle.pointerEvents, width: artRect.width, height: artRect.height,
                contained: artRect.left >= label.left - 1 && artRect.right <= label.right + 1 &&
                  artRect.top >= label.top - 1 && artRect.bottom <= label.bottom + 1 } };
          });
          assert.equal(handoff.text, 'De la pantalla al reporte');
          assert.equal(handoff.pointerEvents, 'none');
          assert.ok(handoff.decorative && handoff.contained);
          assert.equal(handoff.art.hidden, 'true');
          assert.equal(handoff.art.focusable, 'false');
          assert.equal(handoff.art.pointerEvents, 'none');
          assert.ok(handoff.art.contained && handoff.art.width > 0 && handoff.art.height > 0);
          assert.ok(Math.abs(handoff.art.width / handoff.art.height - 144 / 56) < 0.02);
          assert.ok(Number.isFinite(handoff.opacity) && handoff.opacity >= 0 && handoff.opacity <= 1);
          if (fraction !== 0.705 && Math.max(opacity[1], opacity[2]) >= 0.26) {
            assert.ok(handoff.opacity <= 0.01, 'Bridge must not paint over a dominant scene at ' + fraction);
          }
          if (fraction < 0.5) {
            assert.ok(handoff.opacity <= 0.01, 'Bridge is absent from the exterior-to-cabin reveal');
            assert.deepEqual(opacity, [1, 1, 0], 'Photos must remain opaque within their masks');
            const masks = await motionStory.locator('[data-story-mask]').evaluateAll(elements =>
              elements.map(element => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                const percent = style.clipPath.match(/([0-9.]+)%/);
                return { clip: style.clipPath, percent: percent ? Number(percent[1]) : NaN,
                  left: rect.left, top: rect.top, width: rect.width, height: rect.height,
                  transform: style.transform };
              }));
            assert.equal(masks.length, 2);
            const [taxi, tablet] = masks;
            assert.ok(masks.every(mask => mask.clip.startsWith('inset(') && mask.transform === 'none'));
            assert.ok(masks.every(mask => Number.isFinite(mask.percent)));
            assert.ok(Math.abs(taxi.percent + tablet.percent - 100) <= 0.01,
              'Masks partition the stage without overlap or gap at ' + fraction);
            for (const key of ['left', 'top', 'width', 'height']) {
              assert.ok(Math.abs(taxi[key] - tablet[key]) <= 0.1, 'Stationary mask geometry: ' + key);
            }
            const t = (fraction - 0.246) / (0.406 - 0.246);
            const expected = 100 * t * t * (3 - 2 * t);
            assert.ok(Math.abs(taxi.percent - expected) <= 4, 'Reversible spatial reveal at ' + fraction);
            const reveal = taxi.percent / 100;
            assert.ok(Math.abs(edge.fraction - (1 - reveal)) <= 0.01,
              'Editorial edge tracks the actual mask boundary at ' + fraction);
            assert.ok(Math.abs(edge.opacity - 4 * reveal * (1 - reveal)) <= 0.02,
              'Editorial edge fades at the ends of the wipe');
            if (fraction === 0.326) assert.ok(edge.opacity >= 0.98, 'Edge is visible at crossover');
          } else {
            assert.ok(edge.opacity <= 0.01, 'No editorial edge over the report handoff');
            const ease = (start, end) => {
              const t = Math.max(0, Math.min(1, (fraction - start) / (end - start)));
              return t * t * (3 - 2 * t);
            };
            assert.ok(opacity[0] <= 0.01, 'Taxi must not blend with the report');
            assert.ok(Math.abs(opacity[1] - (1 - ease(0.66, 0.705))) <= 0.04,
              'Cabin fades to neutral at ' + fraction);
            assert.ok(Math.abs(opacity[2] - ease(0.705, 0.735)) <= 0.04,
              'Report fades in over neutral at ' + fraction);
            assert.ok(Math.min(opacity[1], opacity[2]) <= 0.005,
              'Report text must never dissolve over the cabin at ' + fraction);
            if (fraction === 0.705) {
              assert.ok(opacity[1] <= 0.01 && opacity[2] <= 0.01,
                'The neutral stage is the intentional handoff');
              assert.ok(handoff.opacity >= 0.98, 'Editorial bridge is fully visible at the neutral handoff');
              if (screenshots) await normalPage.screenshot({ path: path.join(screenshots,
                'advertiser-cinematic-report-neutral-handoff.png') });
            }
            if (fraction === 0.735) {
              assert.ok(opacity[2] >= 0.99, 'Report fully opaque when its chapter becomes active');
              assert.ok(handoff.opacity <= 0.01, 'Bridge is absent from the fully revealed report');
              const reportPaint = await motionStory.locator('[data-tad-stage="report"] > div').evaluate(element =>
                getComputedStyle(element).backgroundColor);
              assert.equal(reportPaint, 'rgb(255, 255, 255)', 'Opaque white report card');
            }
          }
          if (screenshots && (fraction === 0.326 || fraction === 0.735)) {
            await normalPage.screenshot({ path: path.join(screenshots,
              'advertiser-cinematic-crossover-' + (fraction < 0.5 ? 'taxi-tablet' : 'tablet-report') + '.png') });
          }
        }
        // Sample both former text-overlap regions, in both scroll directions.
        for (const [fraction, chapter] of [[0.31, 0], [0.35, 1], [0.70, 1], [0.76, 2], [0.70, 1], [0.35, 1], [0.31, 0]]) {
          await motionOpacityAt(fraction, 'taxi');
          const captions = await motionStory.locator('[data-story-caption]').evaluateAll(
            elements => elements.map(element => Number.parseFloat(getComputedStyle(element).opacity)));
          assert.deepEqual(captions, [0, 1, 2].map(index => index === chapter ? 1 : 0),
            'Exactly one caption must be fully visible at scroll progress ' + fraction);
          const indicators = await motionStory.locator('[data-story-progress]').evaluateAll(
            elements => elements.map(element => Number.parseFloat(getComputedStyle(element).opacity)));
          assert.deepEqual(indicators, captions, 'Chapter indicator must follow the visible caption in both scroll directions');
          const artCaptions = await motionStory.locator('[data-story-art-caption]').evaluateAll(elements =>
            elements.map(element => {
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return { opacity: Number(style.opacity), masked: !!element.closest('[data-story-mask]'),
                clip: style.clipPath, fits: rect.height > 0 && rect.width > 0 &&
                  rect.left >= element.parentElement.getBoundingClientRect().left &&
                  rect.right <= element.parentElement.getBoundingClientRect().right };
            }));
          assert.deepEqual(artCaptions.map(label => label.opacity), captions.slice(0, 2),
            'Only the current scene label is painted, outside the spatial reveal');
          assert.ok(artCaptions.every(label => !label.masked && label.clip === 'none' && label.fits));
          assert.deepEqual(await motionStory.locator('[data-story-progress]').evaluateAll(
            elements => elements.map(element => element.parentElement.nextElementSibling.textContent)),
            ['La ciudad', 'El pasajero', 'Los resultados']);
        }
        const stickyTop = await normalPage.locator('#motion-story > div:first-child')
          .evaluate(element => Number.parseFloat(getComputedStyle(element).top));
        assert.ok(stickyTop >= 88 && stickyTop <= 92,
          'Pinned narrative must respect the 90px sticky navigation.');

        // Laptop-height viewports must retain the artwork, caption and next CTA.
        for (const [width, height] of [[1024, 720], [1366, 768], [1440, 800]]) {
          await normalPage.setViewportSize({ width, height });
          for (const [fraction, chapter, stage] of [[0.07, 0, 'taxi'], [0.52, 1, 'tablet'], [0.92, 2, 'report']]) {
            await motionOpacityAt(fraction, stage);
            await normalPage.waitForFunction(index => {
              const caption = document.querySelector('[data-story-caption="' + index + '"]');
              return caption && Number(getComputedStyle(caption).opacity) === 1;
            }, chapter);
            const geometry = await motionStory.evaluate((section, index) => {
              const sticky = section.firstElementChild;
              const [topline, layout, progress] = sticky.children;
              const [words, art] = layout.children;
              const caption = section.querySelector('[data-story-caption="' + index + '"]');
              const link = words.querySelector('a[href="#interaccion-qr"]');
              const r = el => el.getBoundingClientRect();
              const t = r(topline), p = r(progress), a = r(art), w = r(words);
              const c = r(caption), k = r(link), s = r(sticky);
              return {
                pinned: getComputedStyle(sticky).position === 'sticky',
                headerOverlap: Math.max(0, t.bottom - Math.min(w.top, a.top)),
                progressOverlap: Math.max(0, Math.max(w.bottom, a.bottom) - p.top),
                ctaClip: Math.max(0, s.top - k.top, k.bottom - s.bottom, k.right - s.right, s.left - k.left),
                captionClip: Math.max(0, ...Array.from(caption.children, child => {
                  const b = r(child);
                  return Math.max(c.top - b.top, b.bottom - c.bottom, c.left - b.left, b.right - c.right);
                })),
                artHeight: a.height,
              };
            }, chapter);
            const label = width + 'x' + height + ' chapter ' + (chapter + 1);
            if (screenshots) await normalPage.screenshot({ path: path.join(screenshots,
              'advertiser-cinematic-' + width + 'x' + height + '-' + stage + '.png') });
            assert.equal(geometry.pinned, true, label + ': pinned story');
            assert.ok(geometry.artHeight > 0, label + ': artwork visible');
            for (const metric of ['headerOverlap', 'progressOverlap', 'ctaClip', 'captionClip']) {
              assert.ok(geometry[metric] <= 2, label + ': ' + metric + ' ' + JSON.stringify(geometry));
            }
          }
          await assertNoHorizontalOverflow(normalPage, 'Advertiser cinematic ' + width + 'x' + height);
        }
        await normalPage.setViewportSize({ width: 1440, height: 1000 });
        scrollGeometry.push(await collectScrollGeometry(normalPage, 'animated-desktop'));
        // Diagnostic only: rAF intervals are not compositor FPS or field INP.
        // Record an initial comparable scroll profile before introducing timing gates.
        const scrollSession = await normal.newCDPSession(normalPage);
        const scrollProfile = [];
        try {
          for (const cpuRate of [1, 4]) {
            await scrollSession.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
            for (const [from, to] of [[0.07, 0.92], [0.92, 0.07]]) {
              await motionOpacityAt(from, 'taxi');
              const sample = await normalPage.evaluate(async ({ from, to }) => {
                const story = document.querySelector('#motion-story');
                const top = scrollY + story.getBoundingClientRect().top;
                const span = story.getBoundingClientRect().height - innerHeight;
                const durationMs = 1800;
                const intervals = [];
                const elapsedMs = await new Promise(resolve => {
                  let start;
                  let previous;
                  const frame = now => {
                    if (start === undefined) start = now;
                    if (previous !== undefined) intervals.push(now - previous);
                    previous = now;
                    const t = Math.min(1, (now - start) / durationMs);
                    window.scrollTo(0, top + span * (from + (to - from) * t));
                    if (t < 1) requestAnimationFrame(frame);
                    else resolve(now - start);
                  };
                  requestAnimationFrame(frame);
                });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const sorted = [...intervals].sort((a, b) => a - b);
                const percentile = q => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? null;
                return { from, to, durationMs, elapsedMs, intervals: intervals.length,
                  medianMs: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1),
                  over33Ms: intervals.filter(ms => ms > 33.333).length,
                  over50Ms: intervals.filter(ms => ms > 50).length,
                  finalProgress: (scrollY - top) / span };
              }, { from, to });
              assert.ok(sample.intervals > 1 && Number.isFinite(sample.p95Ms), 'Scroll diagnostic must contain usable intervals');
              assert.ok(Math.abs(sample.finalProgress - to) < 0.01, 'Scroll diagnostic reaches its endpoint');
              scrollProfile.push({ cpuRate, ...sample });
            }
          }
        } finally {
          try {
            await scrollSession.send('Emulation.setCPUThrottlingRate', { rate: 1 });
          } finally {
            await scrollSession.detach();
          }
        }
        const scrollReport = {
          status: 'LOCAL RAF SCROLL DIAGNOSTIC',
          viewport: normalPage.viewportSize(),
          motion: 'normal',
          warmAssets: true,
          samples: scrollProfile,
          limitations: [
            'Synthetic scroll in headless Chromium; not GPU compositor FPS, real hardware or field INP.',
            'One forward and reverse sample per CPU setting; diagnostic only, no timing pass/fail thresholds.',
          ],
        };
        process.stdout.write('CINEMATIC_SCROLL_PROFILE ' + JSON.stringify(scrollReport) + '\n');
        // Resize and preference changes must remove the stage, not merely hide it.
        const outsideStory = normalPage.locator('#hero-brand-name');
        await outsideStory.focus();
        await normalPage.evaluate(() => scrollTo(0, 0));
        await normalPage.setViewportSize({ width: 390, height: 844 });
        await motionStory.locator('[data-tad-stage]').first().waitFor({ state: 'detached' });
        assert.equal(await motionStory.locator('article:visible').count(), 3);
        assert.equal(await outsideStory.evaluate(el => document.activeElement === el), true,
          'A responsive mode change must not steal focus from the brand editor.');
        await normalPage.setViewportSize({ width: 1440, height: 1000 });
        await motionStory.locator('[data-tad-stage]').first().waitFor({ state: 'visible' });
        await normalPage.emulateMedia({ reducedMotion: 'reduce' });
        await motionStory.locator('[data-tad-stage]').first().waitFor({ state: 'detached' });
        assert.equal(await motionStory.locator('article:visible').count(), 3);
        assert.equal(await outsideStory.evaluate(el => document.activeElement === el), true,
          'Reduced motion must not steal focus from the brand editor.');
        await normalPage.emulateMedia({ reducedMotion: 'no-preference' });
        await motionStory.locator('[data-tad-stage]').first().waitFor({ state: 'visible' });
        if (screenshots) fs.writeFileSync(path.join(screenshots, 'advertiser-cinematic-scroll-profile.json'),
          JSON.stringify(scrollReport, null, 2) + '\n');
        await normalPage.evaluate(() => {
          window.__cinematicCtaEvents = [];
          window.umami = { track: callback => window.__cinematicCtaEvents.push(callback({
            url: '/fixture-private?token=fixture', referrer: 'fixture-private', title: 'fixture-private',
          })) };
        });
        const cinematicEvents = () => normalPage.evaluate(() => window.__cinematicCtaEvents.filter(event => event.name === 'cta_clicked'));
        await assertCinematicEntry(normalPage, 'Animated desktop narrative entry');
        assert.equal(await motionStory.getAttribute('data-motion-ready'), 'true');
        await assertCinematicNext(normalPage, 'Animated desktop narrative before consent');
        assert.equal((await cinematicEvents()).length, 0);
        await normalPage.getByRole('button', { name: 'Configuración de cookies', exact: true }).click();
        await normalPage.getByRole('button', { name: 'Aceptar opcionales', exact: true }).click();
        const beforeCinematicScroll = (await cinematicEvents()).length;
        await motionOpacityAt(0.07, 'taxi');
        await motionOpacityAt(0.92, 'report');
        assert.equal((await cinematicEvents()).length, beforeCinematicScroll, 'Scroll alone is not a CTA');
        await assertCinematicNext(normalPage, 'Animated desktop narrative with consent');
        const acceptedCinematic = await cinematicEvents();
        assert.equal(acceptedCinematic.length, beforeCinematicScroll + 1);
        assert.deepEqual(acceptedCinematic.at(-1), {
          url: '/', referrer: '', title: '', name: 'cta_clicked',
          data: { role: 'advertiser', destination: 'campaign_qr', placement: 'cinematic_story' },
        });
        await normalPage.getByRole('button', { name: 'Configuración de cookies', exact: true }).click();
        await rejectCookies(normalPage);
        await assertCinematicNext(normalPage, 'Animated desktop narrative after revocation');
        assert.equal((await cinematicEvents()).length, acceptedCinematic.length);
        for (const width of [320, 360, 390, 430]) {
          await normalPage.setViewportSize({ width, height: 844 });
          await assertCabinPhoto(normalPage, `Advertiser normal motion ${width}px`);
          await assertMobileHeroViewport(normalPage, `Advertiser normal motion ${width}px`, true);
          await assertNoHorizontalOverflow(normalPage, `Advertiser normal motion ${width}px`);
          if (screenshots) await normalPage.screenshot({ path: path.join(screenshots, `landing-v5-${width}-advertiser-first-viewport-normal.png`) });
        }
        await observeAdvertiserCompactHeights(normalPage, 'normal-motion', screenshots, true);
        await assertNoSideEffects(normal, normalEvidence);
      } finally { await normal.close(); }
    });

    await check('Focused animated CTA remains measurable during responsive and reduced-motion transitions', async () => {
      const samples = [];
      for (const trigger of ['reduced-motion', 'compact-viewport', 'short-desktop']) {
        const transition = await browser.newContext({ viewport: { width: 1440, height: 1000 },
          reducedMotion: 'no-preference', serviceWorkers: 'block' });
        const transitionEvidence = evidenceCollector();
        try {
          await guardContext(transition, base, transitionEvidence);
          const transitionPage = await transition.newPage();
          recordErrors(transitionPage, transitionEvidence);
          const response = await transitionPage.goto(base.href, { waitUntil: 'networkidle', timeout: 60_000 });
          assert.equal(response.status(), 200);
          await rejectCookies(transitionPage);
          const story = transitionPage.locator('#motion-story');
          await story.locator('[data-tad-stage]').first().waitFor({ state: 'visible' });
          const cta = story.getByRole('link', { name: 'Ver la interacción QR', exact: true });
          const snapshot = () => story.evaluate(section => {
            const links = [...section.querySelectorAll('a[href="#interaccion-qr"]')];
            const visible = links.filter(link => link.getClientRects().length > 0);
            const link = visible.length === 1 ? visible[0] : null;
            const rect = link?.getBoundingClientRect();
            return {
              scrollTop: scrollY, viewport: { width: innerWidth, height: innerHeight },
              storyHeight: section.getBoundingClientRect().height,
              ready: section.getAttribute('data-motion-ready') === 'true',
              stageCount: section.querySelectorAll('[data-tad-stage]').length,
              visibleCtaCount: visible.length,
              ctaFocused: link !== null && document.activeElement === link,
              ctaTop: rect?.top ?? null, ctaBottom: rect?.bottom ?? null,
              ctaInViewport: !!rect && rect.top >= 0 && rect.bottom <= innerHeight,
            };
          });
          await transitionPage.evaluate(async () => {
            document.documentElement.style.scrollBehavior = 'auto';
            const section = document.querySelector('#motion-story');
            scrollTo(0, scrollY + section.getBoundingClientRect().top
              + (section.getBoundingClientRect().height - innerHeight) * 0.52);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          });
          await cta.scrollIntoViewIfNeeded();
          await cta.focus();
          const before = await snapshot();
          assert.equal(before.ready, true);
          assert.equal(before.stageCount, 3);
          assert.equal(before.visibleCtaCount, 1);
          assert.equal(before.ctaFocused, true);
          assert.equal(before.ctaInViewport, true);
          if (trigger === 'reduced-motion') {
            await transitionPage.emulateMedia({ reducedMotion: 'reduce' });
          } else if (trigger === 'compact-viewport') {
            await transitionPage.setViewportSize({ width: 390, height: 844 });
          } else {
            await transitionPage.setViewportSize({ width: 1440, height: 690 });
          }
          await story.locator('[data-tad-stage]').first().waitFor({ state: 'detached' });
          await transitionPage.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const after = await snapshot();
          assert.equal(after.ready, false);
          assert.equal(after.stageCount, 0);
          assert.equal(after.visibleCtaCount, 1);
          assert.equal(after.ctaFocused, true, trigger + ': equivalent editorial CTA retains focus');
          assert.equal(after.ctaInViewport, true, trigger + ': focused CTA must be on screen');
          assert.equal(await story.locator('article:visible').count(), 3);
          let restored = null;
          if (trigger === 'short-desktop') {
            // Restoring eligibility must not replace the editorial sequence
            // once the visitor is already focused inside it.
            await transitionPage.setViewportSize({ width: 1440, height: 1000 });
            await transitionPage.locator('#motion-story[data-motion-deferred="true"]').waitFor({ state: 'attached' });
            restored = await snapshot();
            assert.equal(restored.ready, false);
            assert.equal(restored.stageCount, 0);
            assert.equal(restored.visibleCtaCount, 1);
            assert.equal(restored.ctaFocused, true, 'Restored height must preserve the editorial CTA focus.');
            assert.equal(restored.ctaInViewport, true, 'Restored height must keep the focused CTA visible.');
            assert.equal(await story.locator('article:visible').count(), 3);
          }
          samples.push({ trigger, before, after, restored, focusPreserved: after.ctaFocused,
            scrollDeltaPx: after.scrollTop - before.scrollTop });
          // Use the transferred focus directly before any helper can refocus.
          await transitionPage.keyboard.press('Enter');
          await transitionPage.waitForURL(url => url.hash === '#interaccion-qr');
          await assertCinematicNext(transitionPage, 'Static narrative after ' + trigger);
          await assertNoSideEffects(transition, transitionEvidence);
        } finally { await transition.close(); }
      }
      const report = { status: 'LOCAL FOCUSED CINEMATIC EXIT REGRESSION PASSED', samples,
        limitation: 'Focus, CTA visibility and keyboard destination are regression gates. Scroll/geometry remain diagnostic; one fresh sample per trigger, with a height restoration roundtrip.' };
      process.stdout.write('CINEMATIC_EXIT_PROFILE ' + JSON.stringify(report) + '\n');
      if (screenshots) fs.writeFileSync(path.join(screenshots, 'advertiser-cinematic-exit-profile.json'),
        JSON.stringify(report, null, 2) + '\n');
    });

    await check('Without JavaScript, advertiser heading and all controls remain opaque at all eight widths', async () => {
      const noJs = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block',
        viewport: { width: 390, height: 844 } });
      const noJsEvidence = evidenceCollector();
      await guardContext(noJs, base, noJsEvidence);
      const staticPage = await noJs.newPage();
      const response = await staticPage.goto(base.href, { waitUntil: 'load', timeout: 60_000 });
      assert.equal(response.status(), 200);
      try {
        for (const width of VIEWPORT_WIDTHS) {
          await staticPage.setViewportSize({ width, height: width >= 1440 ? 1000 : 844 });
          for (const selector of ['#hero-title', '#campaign-city', '#campaign-objective',
            '#campaign-screens', '#campaign-months', '#campaign-production', '#budget-total']) {
            await assertOpaque(staticPage.locator(selector), `Advertiser no-JS ${width}px ${selector}`);
          }
          assert.equal((await staticPage.locator('#hero-title').innerText()).replace(/\s+/g, ' ').trim(),
            'Anuncia tu negocio en pantallas dentro de taxis.');
          await assertAdvertiserLinks(staticPage);
          const staticAdjust = staticPage.locator('#experiencia a[href="#campaign-city"]');
          assert.equal(await staticAdjust.count(), 1);
          assert.equal(await staticAdjust.isVisible(), width <= 760);
          await assertAdvertiserBrand(staticPage);
          await assertAdvertiserHeaderFlow(staticPage, `Advertiser no-JS ${width}px`);
          await assertAdvertiserProductFirst(staticPage, `Advertiser no-JS ${width}px`);
          await assertMobileHeroViewport(staticPage, `Advertiser no-JS ${width}px`);
          if (screenshots && width <= 430) await staticPage.screenshot({ path: path.join(screenshots, `landing-v5-${width}-advertiser-first-viewport-no-js.png`) });
          assert.equal(await staticPage.locator('[data-photo-ready]').count(), 0);
          assert.equal(await staticPage.locator('[data-cabin-photo]').evaluate(img => getComputedStyle(img).visibility), 'hidden');
          const creativeCabin = staticPage.locator('[data-creative-cabin]');
          assert.equal(await creativeCabin.getAttribute('data-creative-rendition'), null);
          assert.equal(await creativeCabin.locator('picture img').evaluate(img => getComputedStyle(img).visibility), 'hidden');
          assert.ok((await creativeCabin.locator('[data-creative-screen]').boundingBox()).height > 0,
            'No-JS creative studio must retain its illustrated screen');
          const chapters = staticPage.locator('#motion-story article');
          const exterior = chapters.locator('[data-static-art="0"] picture');
          assert.equal(await exterior.getAttribute('data-exterior-ready'), null);
          assert.equal(await exterior.locator('img[src], source[srcset]').count(), 0,
            'No-JS retains editorial art without fetching the hidden exterior photo.');
          assert.equal(await exterior.evaluate(el => getComputedStyle(el).visibility), 'hidden');
          const qrPlate = staticPage.locator('#interaccion-qr [data-qr-photo-plate]');
          assert.equal(await qrPlate.locator('img[src="/qr-passenger-journey.svg"]').count(), 1);
          assert.equal(await qrPlate.locator('[data-qr-photo-ad]').evaluate(el => getComputedStyle(el).visibility), 'hidden');
          await assertQrUnderlay(staticPage, `QR no-JS ${width}px`);
          await assertQrSteps(staticPage, `QR steps no-JS ${width}px`);
          const cabin = chapters.locator('[data-static-art="1"] [data-story-cabin-plate]');
          assert.equal(await cabin.count(), 1);
          assert.equal(await cabin.evaluate(el => getComputedStyle(el).visibility), 'hidden');
          const art = chapters.locator('[data-static-art] svg');
          assert.equal(await art.count(), 3, 'Each static chapter must retain its editorial illustration');
          for (const illustration of await art.all()) {
            assert.equal(await illustration.getAttribute('aria-hidden'), 'true');
            const box = await illustration.boundingBox();
            assert.ok(box && box.width > 0 && box.height > 0, 'Static illustration is visible without JavaScript');
            assert.ok(Math.abs(box.width / box.height - 2) < 0.05, 'Static art keeps its intrinsic aspect ratio');
          }
          assert.equal(await chapters.count(), 3,
            'No-JS browser must retain all narrative chapters.');
          assert.equal(await chapters.first().isVisible(), true,
            'No-JS narrative may not disappear on any supported viewport.');
          await assertStaticEditorialRoute(staticPage, 'Advertiser no-JS ' + width);
          const staticCopy = await chapters.locator(':scope > p').evaluateAll(nodes => nodes.map(el => {
            const style = getComputedStyle(el);
            return [parseFloat(style.fontSize), parseFloat(style.lineHeight)];
          }));
          assert.equal(staticCopy.length, 3);
          assert.ok(staticCopy.every(([font, line]) => font === 15 && line >= 26),
            'No-JS editorial reading scale at ' + width + ': ' + JSON.stringify(staticCopy));
          await assertNoHorizontalOverflow(staticPage, `Advertiser no-JS ${width}px`);
          if (screenshots) {
            await qrPlate.scrollIntoViewIfNeeded();
            await qrPlate.locator('img[src="/qr-passenger-journey.svg"]').evaluate(image => image.decode());
            await staticPage.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
            await staticPage.screenshot({
              path: path.join(screenshots, `landing-v5-${width}-advertiser-no-js.png`), fullPage: true });
          }
          scrollGeometry.push(await collectScrollGeometry(staticPage, 'no-js'));
        }
        await observeAdvertiserCompactHeights(staticPage, 'no-js', screenshots);
        await staticPage.evaluate(() => {
          document.documentElement.style.scrollBehavior = 'auto';
        });
        await assertCinematicEntry(staticPage, 'No-JS narrative entry');
        await assertCinematicNext(staticPage, 'No-JS narrative');
        await staticPage.keyboard.press('Tab');
        assert.equal(await staticPage.locator('#interaccion-qr').getByRole('button', { name: 'Restaurante', exact: true })
          .evaluate(element => document.activeElement === element), true, 'No-JS next Tab reaches the first QR control');
        await assertCreativeEntry(staticPage, 'Creative entry no-JS');
        await assertNoSideEffects(noJs, noJsEvidence);
      } finally { await noJs.close(); }
    });

    await check('QR editorial retains a painted underlay while local SVG and phone requests are pending', async () => {
      const delayed = await browser.newContext({ viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const delayedEvidence = evidenceCollector();
      await guardContext(delayed, base, delayedEvidence);
      const delayedPage = await delayed.newPage();
      recordErrors(delayedPage, delayedEvidence);
      const assets = ['/qr-passenger-journey.svg', '/tad-phone-hand-v1.webp']
        .map(asset => new URL(asset, base).href);
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const held = new Set();
      let allHeldResolve;
      const allHeld = new Promise(resolve => { allHeldResolve = resolve; });
      let interceptionTimeout;
      await delayedPage.route(url => assets.includes(url.href), async route => {
        assert.equal(route.request().method(), 'GET');
        held.add(route.request().url());
        if (held.size === assets.length) allHeldResolve();
        await gate;
        await route.continue();
      });
      try {
        const observed = Promise.all(assets.map(url => delayedPage.waitForRequest(request => request.url() === url)));
        await Promise.all([observed, (async () => {
          const response = await delayedPage.goto(base.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          assert.equal(response.status(), 200);
          await rejectCookies(delayedPage);
          await delayedPage.locator('[data-qr-photo-plate]').scrollIntoViewIfNeeded();
        })()]);
        // A request event can precede the route callback. Wait for the actual
        // interception acknowledgements, not just request initiation.
        await Promise.race([allHeld, new Promise((_, reject) => {
          interceptionTimeout = setTimeout(() => reject(new Error(
            'QR requests not intercepted: ' + assets.filter(url => !held.has(url)).join(', '),
          )), 30_000);
        })]);
        assert.deepEqual([...held].sort(), [...assets].sort(), 'Both QR requests must be held');
        const before = await assertQrUnderlay(delayedPage, 'Pending QR assets');
        assert.equal(before.svgReady, false);
        if (screenshots) await delayedPage.locator('[data-qr-photo-plate]').screenshot({
          path: path.join(screenshots, 'landing-qr-pending-390.png') });
        release();
        // Require natural load and readiness, without forcing img.decode().
        await delayedPage.locator('[data-qr-photo-ad]').waitFor({ state: 'visible' });
        await assertQrEditorial(delayedPage, 390, 'TU RESTAURANTE', 'VER EL MENÚ');
        if (screenshots) await delayedPage.locator('[data-qr-photo-plate]').screenshot({
          path: path.join(screenshots, 'landing-qr-loaded-390.png') });
        await assertNoSideEffects(delayed, delayedEvidence);
      } finally {
        clearTimeout(interceptionTimeout);
        release();
        await delayed.close();
      }
    });

    await check('QR editorial falls back after real image decode errors, including without JS', async () => {
      for (const [width, mode, js] of [[320, 'hand', true], [960, 'cabin', true],
        [961, 'all', true], [390, 'all', false]]) {
        const scenario = await browser.newContext({ viewport: { width, height: 844 },
          javaScriptEnabled: js, reducedMotion: 'reduce', serviceWorkers: 'block' });
        const failureEvidence = evidenceCollector();
        await guardContext(scenario, base, failureEvidence);
        const failurePage = await scenario.newPage();
        recordErrors(failurePage, failureEvidence);
        const svg = '/qr-passenger-journey.svg';
        const cabin = width <= 960 ? '/tad-cabin-mobile-v3.webp' : '/tad-cabin-desktop-v3.webp';
        const hand = '/tad-phone-hand-v1.webp';
        const broken = mode === 'hand' ? [hand] : mode === 'cabin' ? [cabin] : [svg, cabin, hand];
        const intercepted = new Set();
        // Exact same-origin image URLs only. HTTP 200 corrupt bytes exercise
        // actual browser image decoding without weakening console/error guards.
        await failurePage.route(url => broken.some(asset => new URL(asset, base).href === url.href), async route => {
          assert.equal(route.request().method(), 'GET');
          const pathname = new URL(route.request().url()).pathname;
          intercepted.add(pathname);
          await route.fulfill({ status: 200,
            contentType: pathname.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
            body: 'not an image' });
        });
        try {
          const response = await failurePage.goto(base.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          assert.equal(response.status(), 200);
          if (js) await rejectCookies(failurePage);
          const plate = failurePage.locator('[data-qr-photo-plate]');
          await plate.scrollIntoViewIfNeeded();
          await failurePage.waitForFunction(() => [...document.querySelectorAll('[data-qr-photo-plate] img')].every(image => image.complete));
          const images = await plate.locator('img').evaluateAll(elements => elements.map(image => ({
            pathname: new URL(image.currentSrc || image.src).pathname, width: image.naturalWidth,
          })));
          assert.equal(images.length, 3);
          for (const image of images) assert.equal(image.width > 0, !broken.includes(image.pathname),
            'Unexpected image decode state: ' + JSON.stringify(image));
          assert.deepEqual([...intercepted].sort(), [...broken].sort());
          const info = await assertQrUnderlay(failurePage, `QR decode failure ${width} ${mode} JS=${js}`);
          assert.equal(info.svgReady, mode !== 'all');
          await assertNoHorizontalOverflow(failurePage, `QR decode failure ${width}`);
          if (screenshots) await plate.screenshot({
            path: path.join(screenshots, `landing-qr-fallback-${width}-${mode}-${js ? 'js' : 'nojs'}.png`) });
          await assertNoSideEffects(scenario, failureEvidence);
        } finally { await scenario.close(); }
      }
    });

    await check('Slow 3G preserves content and readable simulation', async () => {
      const slow = await browser.newContext({ viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const slowEvidence = evidenceCollector();
      await guardContext(slow, base, slowEvidence);
      const slowPage = await slow.newPage();
      recordErrors(slowPage, slowEvidence);
      const session = await slow.newCDPSession(slowPage);
      await session.send('Network.enable');
      await session.send('Network.emulateNetworkConditions', { offline: false, latency: 400,
        downloadThroughput: 50 * 1024, uploadThroughput: 50 * 1024, connectionType: 'cellular3g' });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await slowPage.goto(base.href, { waitUntil: 'load', timeout: 120_000 });
      await assertOpaque(slowPage.getByRole('heading', { level: 1 }), 'Advertiser slow-3G heading');
      await rejectCookies(slowPage);
      assert.equal(await slowPage.locator('#budget-total').count(), 1);
      assert.equal(await slowPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await assertNoSideEffects(slow, slowEvidence);
      await slow.close();
    });

    await check('Referral receipt is conditional and does not discount the public budget', async () => {
      const referralContext = await browser.newContext({ viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce', serviceWorkers: 'block' });
      const referralEvidence = evidenceCollector();
      await guardContext(referralContext, base, referralEvidence);
      const referralPage = await referralContext.newPage();
      recordErrors(referralPage, referralEvidence);
      try {
        for (const [search, received] of [['?ref=DRIVER_FIXTURE', true], ['?ref=one&ref=two', false], ['', false]]) {
          const url = new URL(base.href);
          url.search = search;
          const response = await referralPage.goto(url.href, { waitUntil: 'networkidle' });
          assert.equal(response.status(), 200);
          const status = referralPage.locator('#campaign-referral-status');
          const text = await status.innerText();
          if (received) {
            assert.match(text, /40 %.*validación del servidor/);
            assert.match(text, /Este subtotal no incluye el descuento/);
            assert.doesNotMatch(text, /DRIVER_FIXTURE/);
          } else {
            assert.equal(text.trim(), '');
          }
          assert.equal(amount(await referralPage.locator('#budget-total').innerText()), 15000);
          const href = await referralPage.locator('#campaign-next').getAttribute('href');
          assert.equal(new URL(href, base).searchParams.get('ref'), received ? 'DRIVER_FIXTURE' : null);
          await assertNoHorizontalOverflow(referralPage, 'Referral receipt at 390px');
          await recordCommercialResultReflow(referralPage, 'Referral fixture normal zoom', commercialResultReflow, received);
          if (received) {
            const originalZoom = await referralPage.evaluate(() => document.documentElement.style.zoom);
            try {
              await referralPage.evaluate(() => { document.documentElement.style.zoom = '2'; });
              await recordCommercialResultReflow(referralPage, 'Active referral fixture CSS zoom200%', commercialResultReflow, true);
            } finally {
              await referralPage.evaluate(zoom => { document.documentElement.style.zoom = zoom; }, originalZoom);
            }
          }
        }
        await assertNoSideEffects(referralContext, referralEvidence);
      } finally { await referralContext.close(); }
    });

    await check('No private, remote or service worker side effects occurred', async () => {
      await assertNoSideEffects(context, evidence);
    });
    const geometryReport = {
      schemaVersion: 1, sha: gitSha(), utc: new Date().toISOString(),
      dirtyWorkingTree: execFileSync('git', ['status', '--porcelain'],
        { cwd: ROOT, encoding: 'utf8' }).trim().length > 0,
      units: 'CSS pixels, document coordinates, zoom 100%',
      cases: scrollGeometry,
    };
    assert.equal(scrollGeometry.length, 2 * VIEWPORT_WIDTHS.length + 1);
    if (screenshots) fs.writeFileSync(path.join(screenshots, 'landing-scroll-geometry.json'),
      JSON.stringify(geometryReport, null, 2) + '\n');
    process.stdout.write(JSON.stringify({ result: 'PASS', utc: new Date().toISOString(),
      sha: gitSha(), dirtyWorkingTree: execFileSync('git', ['status', '--porcelain'],
        { cwd: ROOT, encoding: 'utf8' }).trim().length > 0,
      baseUrl: base.href, checks: results.length, screenshots,
      developmentHmrAllowed: process.env.LANDING_ALLOW_DEV_HMR === 'true',
      allowedDevelopmentHmrConnections: evidence.devHmr.length,
      checksRun: results,
      scrollGeometry: geometryReport,
      commercialResultReflow: { schemaVersion: 1, diagnosticOnly: false,
        overflowThresholdPaintedPx: 2, scrollOverflowThresholdCssPx: 1,
        cases: commercialResultReflow },
      omitted: ['Authenticated portal sessions and RBAC backend execution', 'Real signup or payment',
        'Production and staging hosts', 'Full WCAG audit and assistive technology',
        'Native browser zoom certification', 'Lighthouse and field Core Web Vitals', 'Player offline licensing'] }, null, 2) + '\n');
  } catch (error) {
    process.stderr.write(`FAIL ${error.message}\n${results.length} earlier checks passed; remaining checks NOT RUN.\n`);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

module.exports = { localBaseUrl, loadChromium, outsideDirectory, gitSha, guardContext,
  evidenceCollector, recordErrors, assertNoSideEffects, rejectCookies, main };
if (require.main === module) main().catch(error => {
  process.stderr.write(`FAIL ${error.message}\n`);
  process.exitCode = 1;
});
