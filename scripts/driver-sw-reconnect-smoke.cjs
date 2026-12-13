'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createRequire } = require('node:module');

const driverDir = path.resolve(__dirname, '../apps/driver');
const { chromium } = createRequire(path.join(driverDir, 'package.json'))('playwright');
const worker = fs.readFileSync(path.join(driverDir, 'public/service-worker.js'));
const state = { status: 200, label: 'shell-A', cacheControl: 'public, max-age=0', posts: 0 };

function send(res, status, body, type = 'text/html', cacheControl = 'public, max-age=0') {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': cacheControl,
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function html(label) {
  return '<!doctype html><html><body>' + label + '</body></html>';
}

// Synthetic origin, no real authentication, backend, or remote data.
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (req.method === 'POST' && pathname === '/api/proxy/fixture') {
    state.posts++;
    req.resume();
    return send(res, 200, '{"ok":true}', 'application/json', 'no-store');
  }
  if (req.method !== 'GET') return send(res, 405, 'method rejected');
  if (pathname === '/service-worker.js') return send(res, 200, worker, 'application/javascript', 'no-store');
  if (pathname === '/favicon.svg' || pathname === '/icons/icon.svg') {
    return send(res, 200, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml');
  }
  if (pathname === '/manifest.json') return send(res, 200, '{}', 'application/json');
  if (pathname === '/driver/dashboard') {
    if (state.status === 307) {
      res.writeHead(307, { Location: '/driver/login', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return send(res, state.status, html(state.label), 'text/html', state.cacheControl);
  }
  if (pathname === '/') return send(res, 200, html('public'));
  if (pathname === '/driver/login') return send(res, 200, html('login'), 'text/html', 'no-store');
  return send(res, 404, html('not found'), 'text/html', 'no-store');
});

async function main() {
  let browser;
  let context;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ serviceWorkers: 'allow' });
    // No external URLs are part of the fixture.
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === base ? route.continue() : route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    async function go(pathname, status, label) {
      const response = await page.goto(base + pathname, { waitUntil: 'domcontentloaded', timeout: 15000 });
      assert.ok(response, pathname);
      assert.equal(response.status(), status, pathname);
      assert.ok((await page.locator('body').innerText()).includes(label), pathname + ': ' + label);
      return response;
    }
    const cached = () => page.evaluate(async () => {
      for (const name of await caches.keys()) {
        if (await (await caches.open(name)).match('/driver/dashboard')) return true;
      }
      return false;
    });
    const queue = () => page.evaluate(() => localStorage.getItem('fixture-offline-queue'));

    await go('/', 200, 'public');
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/service-worker.js');
      await navigator.serviceWorker.ready;
    });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    console.log('PASS worker active');

    await go('/driver/dashboard', 200, 'shell-A');
    assert.equal(await cached(), true);
    await page.evaluate(() => localStorage.setItem('fixture-offline-queue', 'pending'));
    console.log('PASS eligible shell');

    await context.setOffline(true);
    const offline = await go('/driver/dashboard', 200, 'shell-A');
    assert.equal(offline.fromServiceWorker(), true);
    assert.equal(await queue(), 'pending');
    await go('/driver/wallet', 503, 'Offline');
    console.log('PASS offline shell and exact navigation scope');

    await context.setOffline(false);
    Object.assign(state, { status: 503, label: 'provider unavailable', cacheControl: 'no-store' });
    await go('/driver/dashboard', 503, 'provider unavailable');
    assert.equal(await cached(), true);
    console.log('PASS provider 503 remains authoritative');

    Object.assign(state, { status: 403, label: 'rejected' });
    await go('/driver/dashboard', 403, 'rejected');
    assert.equal(await cached(), false);
    await context.setOffline(true);
    await go('/driver/dashboard', 503, 'Offline');
    console.log('PASS rejection invalidates offline shell');

    await context.setOffline(false);
    Object.assign(state, { status: 200, label: 'shell-B', cacheControl: 'public, max-age=0' });
    await go('/driver/dashboard', 200, 'shell-B');
    assert.equal(await cached(), true);
    console.log('PASS reconnect recovers current shell');

    Object.assign(state, { status: 307, cacheControl: 'no-store' });
    await go('/driver/dashboard', 200, 'login');
    assert.equal(page.url(), base + '/driver/login');
    assert.equal(await cached(), false);
    console.log('PASS authentication redirect not cached');

    Object.assign(state, { status: 200, label: 'private shell', cacheControl: 'private, no-store' });
    await go('/driver/dashboard', 200, 'private shell');
    assert.equal(await cached(), false);
    await context.setOffline(true);
    await go('/driver/dashboard', 503, 'Offline');
    console.log('PASS private response is not recoverable');

    await context.setOffline(false);
    await go('/', 200, 'public');
    assert.equal(await page.evaluate(async () => {
      const response = await fetch('/api/proxy/fixture', { method: 'POST', body: 'fixture' });
      return response.ok;
    }), true);
    assert.equal(state.posts, 1);
    assert.equal(await queue(), 'pending');
    console.log('PASS POST bypass and local sentinel preserved');
    console.log('TAD_DRIVER_SW_BROWSER_CONTRACT_PASS');
  } finally {
    try {
      if (context) await context.close();
      if (browser) await browser.close();
    } finally {
      if (server.listening) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
