const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const ts = require('typescript');

const driverDir = path.resolve(__dirname, '../apps/driver');
const driverRequire = createRequire(path.join(driverDir, 'package.json'));
const pwaRequire = createRequire(driverRequire.resolve('@ducanh2912/next-pwa'));
const withPWA = driverRequire('@ducanh2912/next-pwa').default;
const webpack = pwaRequire('webpack');

test('the real Driver PWA plugin preserves precache defaults and manual registration', () => {
  const temporaryRoot = fs.realpathSync.native(os.tmpdir());
  const fixture = fs.mkdtempSync(path.join(temporaryRoot, 'tad-driver-pwa-config-'));
  try {
    fs.mkdirSync(path.join(fixture, 'public'));
    fs.writeFileSync(path.join(fixture, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2020"}}');
    const filename = path.join(driverDir, 'next.config.ts');
    const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    const mod = { exports: {} };
    // Execute the production config and real PWA factory. Only Sentry's build wrapper
    // is isolated; no SDK initialization, provider calls, compilation or app startup.
    const imports = {
      path,
      '@ducanh2912/next-pwa': { __esModule: true, default: withPWA },
      '@sentry/nextjs/config': { withSentryConfig: config => config },
    };
    new Function('module', 'exports', 'require', 'process', '__dirname', compiled)(
      mod, mod.exports, name => {
        assert.ok(Object.hasOwn(imports, name), `Unexpected provider import: ${name}`);
        return imports[name];
      }, { env: { NODE_ENV: 'production' }, cwd: () => fixture }, driverDir,
    );
    const config = mod.exports.default;
    const result = config.webpack({
      plugins: [], resolve: { alias: {} }, output: { publicPath: '/_next/' },
      entry: async () => ({ 'main.js': [] }),
    }, {
      isServer: false, dev: false, dir: fixture, buildId: 'fixture-build', webpack,
      config: {
        ...config, typescript: { tsconfigPath: 'tsconfig.json' },
        distDir: '.next', pageExtensions: ['tsx', 'ts', 'js', 'jsx'],
      },
    });
    const generation = result.plugins.find(plugin => plugin.constructor.name === 'GenerateSW');
    assert.ok(generation, 'The real plugin must construct GenerateSW.');
    const registration = result.plugins.find(plugin => plugin.definitions?.__PWA_ENABLE_REGISTER__);
    assert.equal(registration?.definitions.__PWA_ENABLE_REGISTER__, 'false');
    assert.equal(registration.definitions.__PWA_RELOAD_ON_ONLINE__, 'false');
    assert.equal(registration.definitions.__PWA_CACHE_ON_FRONT_END_NAV__, 'false');

    const excludes = asset => generation.config.exclude.some(rule =>
      typeof rule === 'function' ? rule({ asset: { name: asset } }) : rule.test(asset));
    for (const asset of ['static/chunks/driver.js.map', '/_next/static/media/font.woff2',
      'manifest.js', 'server/middleware-manifest.json', 'app-build-manifest.json']) {
      assert.equal(excludes(asset), true, asset);
    }
    for (const asset of ['static/chunks/driver.js', 'static/css/driver.css', 'dynamic-css-manifest.json']) {
      assert.equal(excludes(asset), false, asset);
    }

    const dashboard = generation.config.runtimeCaching.find(rule =>
      rule.options?.cacheName === 'tad-driver-dashboard-assets');
    assert.ok(dashboard);
    assert.equal(dashboard.handler, 'StaleWhileRevalidate');
    assert.equal(dashboard.urlPattern({ url: new URL('https://fixture.invalid/driver/dashboard'),
      request: { method: 'GET', destination: '' } }), true);
    assert.equal(dashboard.urlPattern({ url: new URL('https://fixture.invalid/api/proxy/wallet'),
      request: { method: 'POST', destination: '' } }), false);
    assert.equal(dashboard.urlPattern({ url: new URL('https://fixture.invalid/_next/static/chunk.js'),
      request: { method: 'GET', destination: 'script' } }), true);
    assert.equal(dashboard.options.expiration.maxEntries, 160);
    assert.equal(dashboard.options.expiration.maxAgeSeconds, 60 * 60 * 24 * 7);
  } finally {
    assert.equal(path.dirname(fixture), temporaryRoot);
    assert.ok(path.basename(fixture).startsWith('tad-driver-pwa-config-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

function workerHarness(worker, URL, Request, Response) {
  const origin = 'https://fixture.invalid';
  const values = new Map();
  const handlers = new Map();
  let network;
  let failure = false;
  let storageFailure = false;
  let fetchCalls = 0;
  const key = request => typeof request === 'string' ? new URL(request, origin).href : request.url;
  const cache = {
    match: async request => values.get(key(request)),
    put: async (request, response) => { values.set(key(request), response); },
    delete: async request => values.delete(key(request)),
    keys: async () => [],
    addAll: async () => {},
  };
  const self = {
    location: { origin },
    addEventListener: (name, handler) => handlers.set(name, handler),
    skipWaiting() {},
    clients: { claim() {}, matchAll: async () => [] },
  };
  const caches = {
    open: async () => {
      if (storageFailure) throw new Error('fixture storage unavailable');
      return cache;
    },
    match: cache.match,
  };
  new Function('self', 'caches', 'fetch', 'URL', 'Request', 'Response', worker)(
    self, caches, async () => {
      fetchCalls++;
      if (failure) throw new Error('fixture offline');
      return network;
    }, URL, Request, Response,
  );
  return {
    values,
    response(pathname, status = 200, options = {}) {
      const headers = { 'content-type': 'text/html; charset=utf-8', ...options.headers };
      return {
        url: new URL(pathname, origin).href, status, ok: status >= 200 && status < 300,
        redirected: false, type: 'basic', clone() { return this; },
        headers: { get: name => headers[name.toLowerCase()] ?? null },
        ...Object.fromEntries(Object.entries(options).filter(([name]) => name !== 'headers')),
      };
    },
    online(response) { network = response; failure = false; },
    offline() { failure = true; },
    storageFailure() { storageFailure = true; },
    calls: () => fetchCalls,
    async navigate(pathname, options = {}) {
      let response;
      handlers.get('fetch')({
        request: { url: new URL(pathname, origin).href, method: 'GET', mode: 'navigate',
          destination: 'document', ...options },
        respondWith: promise => { response = promise; },
        waitUntil() {},
      });
      return response;
    },
  };
}

async function checkNetworkAuthority(h, assert) {
  const url = 'https://fixture.invalid/driver/dashboard';
  const valid = h.response('/driver/dashboard');
  h.online(valid);
  assert.equal(await h.navigate('/driver/dashboard'), valid);
  assert.equal(h.values.get(url), valid);
  for (const status of [401, 403, 503]) {
    h.values.set(url, valid);
    const result = h.response('/driver/dashboard', status);
    h.online(result);
    assert.equal(await h.navigate('/driver/dashboard'), result);
    assert.equal(h.values.has(url), status === 503);
  }
  for (const redirected of [
    h.response('/driver/login', 200, { redirected: true }),
    h.response('/driver/dashboard', 0, { type: 'opaqueredirect' }),
  ]) {
    h.values.set(url, valid);
    h.online(redirected);
    assert.equal(await h.navigate('/driver/dashboard'), redirected);
    assert.equal(h.values.has(url), false);
  }
  for (const headers of [
    { 'cache-control': 'no-store' },
    { 'cache-control': 'private, max-age=0' },
    { 'cache-control': 'no-cache' },
    { vary: 'Cookie' },
    { vary: 'Authorization' },
    { vary: '*' },
    { 'content-type': 'application/json' },
  ]) {
    h.values.set(url, valid);
    const result = h.response('/driver/dashboard', 200, { headers });
    h.online(result);
    assert.equal(await h.navigate('/driver/dashboard'), result);
    assert.equal(h.values.has(url), false);
  }
}

async function checkOfflineRecovery(h, assert) {
  const url = 'https://fixture.invalid/driver/dashboard';
  const valid = h.response('/driver/dashboard');
  h.online(valid);
  await h.navigate('/driver/dashboard');
  h.offline();
  assert.equal(await h.navigate('/driver/dashboard'), valid);
  for (const pathname of ['/driver/wallet', '/driver/dashboard?fixture=1']) {
    assert.equal((await h.navigate(pathname)).status, 503);
  }
  h.values.set(url, h.response('/driver/login', 200, { redirected: true }));
  assert.equal((await h.navigate('/driver/dashboard')).status, 503);
  h.values.set(url, h.response('/driver/dashboard', 200, { headers: { 'cache-control': 'private' } }));
  assert.equal((await h.navigate('/driver/dashboard')).status, 503);
  h.online(valid);
  h.storageFailure();
  assert.equal(await h.navigate('/driver/dashboard'), valid);
  const calls = h.calls();
  assert.equal(await h.navigate('/api/proxy/drivers/me/hub'), undefined);
  assert.equal(await h.navigate('/driver/dashboard', { method: 'POST' }), undefined);
  assert.equal(h.calls(), calls);
}

test('manual driver worker honors network authentication responses before cached shells', async () => {
  const worker = fs.readFileSync(path.join(driverDir, 'public/service-worker.js'), 'utf8');
  await checkNetworkAuthority(workerHarness(worker, URL, Request, Response), assert);
});

test('manual driver worker recovers only an exact reusable shell on connection loss', async () => {
  const worker = fs.readFileSync(path.join(driverDir, 'public/service-worker.js'), 'utf8');
  await checkOfflineRecovery(workerHarness(worker, URL, Request, Response), assert);
});
