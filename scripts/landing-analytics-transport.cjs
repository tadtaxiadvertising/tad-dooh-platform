#!/usr/bin/env node
'use strict';

// Built portals must use cookie-qa / http://127.0.0.1:3199/script.js.
// Real script load and HTTP collection against the existing local fixture only.
const assert = require('node:assert/strict');
const { localBaseUrl, loadChromium } = require('./landing-v3-smoke.cjs');
const TRACKER = 'http://127.0.0.1:3199';

async function status() {
  const response = await fetch(TRACKER + '/status', { redirect: 'error' });
  assert.equal(response.ok, true);
  return response.json();
}

async function until(predicate, message) {
  const deadline = Date.now() + 10000;
  do {
    const current = await status();
    if (predicate(current)) return current;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(message);
}

async function exercise(browser, role, base) {
  const initial = await status();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const unexpected = [];
  const requests = [];
  const errors = [];
  try {
    await context.route('**/*', route => {
      const request = route.request();
      const target = new URL(request.url());
      const method = request.method();
      if (['data:', 'blob:'].includes(target.protocol)) return route.continue();
      if (target.origin === TRACKER && !target.search && !target.hash &&
          ((target.pathname === '/script.js' && method === 'GET') ||
           (target.pathname === '/collect' && ['OPTIONS', 'POST'].includes(method)))) {
        requests.push(method + ' ' + target.pathname);
        return route.continue();
      }
      if (target.origin === base.origin && ['GET', 'HEAD'].includes(method) &&
          !/^\/(?:api|auth|rest|realtime)(?:\/|$)/.test(target.pathname)) {
        return route.continue();
      }
      unexpected.push(method + ' ' + target.origin + target.pathname);
      return route.abort('blockedbyclient');
    });
    await context.routeWebSocket(/.*/, socket => {
      unexpected.push('WebSocket');
      socket.close();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.name));
    await page.goto(base.href + '?private=fixture-private#fixture-fragment', { waitUntil: 'domcontentloaded' });
    const reject = page.getByRole('button', { name: 'Rechazar opcionales', exact: true });
    const accept = page.getByRole('button', { name: 'Aceptar opcionales', exact: true });
    const settings = page.getByRole('button', { name: 'Configuración de cookies', exact: true });
    await reject.click();
    await reject.waitFor({ state: 'hidden' });
    const link = role === 'advertiser'
      ? page.locator('.landing-hero a[href="#experiencia"]').first()
      : page.locator('section[aria-labelledby="hero-title"] a[href="#calculadora"]').first();
    // Use actual public anchors only; no navigation into account flows.
    await link.press('Enter');
    const slider = role === 'advertiser' ? page.locator('#campaign-screens') : page.locator('#driver-lab-ads');
    await slider.press('ArrowRight');
    await slider.press('Tab');
    assert.equal((await status()).loads, initial.loads);
    assert.equal((await status()).events.length, initial.events.length);
    assert.deepEqual(requests, [], 'Denied interaction must not contact the collector');

    await settings.click();
    await accept.click();
    await accept.waitFor({ state: 'hidden' });
    const viewed = await until(s => s.events.slice(initial.events.length).some(event =>
      event.name === 'landing_view' && event.data?.role === role), role + ' missing landing_view receipt');
    assert.equal(viewed.loads, initial.loads + 1);
    assert.equal(await page.locator('script[data-website-id="cookie-qa"]').count(), 1);
    const receivedBefore = viewed.events.length;
    await link.press('Enter');
    await slider.press('ArrowRight');
    await slider.press('Tab');
    const legacy = role === 'advertiser' ? 'budget_demo_used' : 'earnings_demo_used';
    const destination = role === 'advertiser' ? 'advertiser_lab' : 'driver_lab';
    const received = await until(s => {
      const events = s.events.slice(receivedBefore);
      return ['cta_clicked', 'simulator_engaged', legacy].every(name =>
        events.some(event => event.name === name && event.data?.role === role));
    }, role + ' missing commercial HTTP receipts');
    const named = received.events.slice(initial.events.length).filter(event => event.name);
    const exact = (name, data) => {
      const matching = named.filter(event => event.name === name);
      assert.equal(matching.length, 1, name + ' receipt must be unique');
      assert.deepEqual(matching[0].data, data);
    };
    exact('landing_view', { role });
    exact('simulator_engaged', { role });
    exact('cta_clicked', { role, destination, placement: 'hero' });
    if (role === 'driver') exact(legacy, { role });
    else {
      const budget = named.filter(event => event.name === legacy);
      assert.equal(budget.length, 1);
      assert.equal(budget[0].data.screens, Number(await slider.inputValue()));
      assert.deepEqual(Object.keys(budget[0].data).sort(), [
        'city', 'includeProduction', 'months', 'objective', 'role', 'screens',
      ]);
    }
    for (const event of received.events.slice(initial.events.length)) {
      assert.equal(event.url, '/');
      assert.equal(event.title, '');
      assert.equal(event.referrer, '');
      assert.equal(JSON.stringify(event).includes('fixture-private'), false);
    }
    assert.equal(received.invalidAutoTrack, false);

    await settings.click();
    await reject.click();
    await reject.waitFor({ state: 'hidden' });
    await page.locator('script[data-website-id="cookie-qa"]').waitFor({ state: 'detached' });
    const beforeRevoked = await status();
    const requestsBefore = requests.length;
    await link.press('Enter');
    await slider.press('ArrowRight');
    await slider.press('Tab');
    // Observe a bounded quiet window after real interaction; the in-browser
    // request ledger also detects a blocked/attempted transmission.
    await page.waitForTimeout(300);
    const after = await status();
    assert.equal(after.events.length, beforeRevoked.events.length);
    assert.equal(after.loads, beforeRevoked.loads);
    assert.equal(requests.length, requestsBefore);
    assert.deepEqual(unexpected, [], 'No third-party, private API or WebSocket traffic');
    assert.deepEqual(errors, []);
    console.log('PASS ' + role + ' local HTTP: one script load; exact view, CTA and simulator receipts; denied/revoked silent');
  } finally {
    await context.close();
  }
}

async function main() {
  const advertiser = localBaseUrl(process.env.LANDING_BASE_URL);
  const driver = localBaseUrl(process.env.DRIVER_LANDING_BASE_URL);
  assert.notEqual(advertiser.origin, driver.origin);
  assert.notEqual(advertiser.origin, TRACKER);
  assert.notEqual(driver.origin, TRACKER);
  const browser = await loadChromium().launch({ headless: true });
  try {
    await exercise(browser, 'advertiser', advertiser);
    await exercise(browser, 'driver', driver);
  } finally {
    await browser.close();
  }
}

if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
