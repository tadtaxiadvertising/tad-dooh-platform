const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');

// Compile current sources without initializing real providers, storage or clients.
function loadTs(relativePath, options = {}) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} };
  const requireStub = name => {
    options.importLog?.push(name);
    if (Object.hasOwn(options.imports || {}, name)) return options.imports[name];
    if (options.resolveImport) return options.resolveImport(name);
    throw new Error(`Unexpected import in isolated driver test: ${name}`);
  };
  const execute = new Function('exports', 'require', 'module', 'process', 'window',
    'document', 'navigator', 'URL', 'atob', 'console', 'fetch', 'localStorage',
    'setInterval', 'clearInterval', 'indexedDB', source);
  execute(mod.exports, requireStub, mod, { env: options.env || {} },
    options.window, undefined, options.navigator || {}, URL, atob, options.console || console,
    options.fetch || (() => { throw new Error('Real fetch is forbidden in this fixture.'); }),
    options.localStorage, options.setInterval || setInterval, options.clearInterval || clearInterval, options.indexedDB);
  return mod.exports;
}

function middlewareHarness(options = {}) {
  let supabaseCalls = 0;
  const fetchCalls = [];
  const legal = loadTs('packages/services/cookie-consent.ts');
  const makeResponse = (kind, destination) => {
    const written = [];
    return { kind, ...(destination ? { destination } : {}), cookies: {
      set(...args) {
        written.push(args.length === 1 ? args[0] : { name: args[0], value: args[1], ...args[2] });
      },
      getAll: () => written,
    } };
  };
  function MockNextResponse(body, init) {
    return { ...makeResponse('unavailable'), status: init.status, headers: init.headers, body };
  }
  MockNextResponse.next = () => makeResponse('next');
  MockNextResponse.redirect = url => makeResponse('redirect', url.href);
  const middleware = loadTs('apps/driver/middleware.ts', {
    env: options.env || {},
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (!options.legacyResponse) throw new Error('Fixture issuer unavailable');
      return options.legacyResponse();
    },
    imports: {
      '@tad/services/session-cookies': {
        AUTH_COOKIE_MAX_AGE: 604800,
        readAccessTokenCookie: cookies => cookies.find(cookie => cookie.name === 'fixture-session')?.value || null,
      },
      '@tad/services/cookie-consent': { isPublicLegalPath: legal.isPublicLegalPath },
      'next/server': { NextResponse: MockNextResponse },
      '@supabase/ssr': { createServerClient(_url, _key, config) {
        supabaseCalls++;
        return { auth: { async getUser() {
          if (options.refresh) config.cookies.setAll(options.refresh);
          if (!options.supabaseResponse) throw new Error('Fixture provider unavailable');
          return options.supabaseResponse();
        } } };
      } },
    },
  }).middleware;
  return {
    async run(pathname, token, canonical = false) {
      const url = new URL(pathname, 'http://127.0.0.1:3004');
      const cookies = token ? [{ name: 'fixture-session', value: token }] : [];
      if (canonical) cookies.push({ name: 'sb-fixture-auth-token', value: 'fixture-canonical' });
      const response = await middleware({ url: url.href, nextUrl: url, headers: new Headers(),
        cookies: { getAll: () => cookies, set() {} } });
      const { cookies: outputCookies, ...result } = response;
      return { ...result, ...(outputCookies.getAll().length ? { cookies: outputCookies.getAll() } : {}) };
    },
    calls: () => supabaseCalls,
    fetchCalls,
  };
}

function fixtureToken(role) {
  return `fixture.${Buffer.from(JSON.stringify({ app_metadata: { role } })).toString('base64url')}.signature`;
}

test('driver guest root is public, including malformed and other-role sessions', async () => {
  const harness = middlewareHarness();
  for (const token of [undefined, 'malformed', fixtureToken('ADVERTISER')]) {
    assert.equal((await harness.run('/', token)).kind, 'next');
  }
  assert.equal(harness.calls(), 0);
});

test('driver entry redirects require issuer-verified password session identity', async () => {
  const token = fixtureToken('DRIVER');
  for (const status of ['OPERATIVO', 'PENDIENTE_PAGO']) {
    const harness = middlewareHarness({
      env: { INTERNAL_BACKEND_URL: 'http://fixture.invalid/api/v1', BACKEND_URL: 'https://other.invalid' },
      legacyResponse: () => ({ ok: true, json: async () => ({ role: 'DRIVER', driverId: 'fixture-driver', status }) }),
    });
    for (const pathname of ['/', '/driver/login', '/login']) {
      assert.deepEqual(await harness.run(pathname, token), {
        kind: 'redirect', destination: 'http://127.0.0.1:3004/driver/dashboard',
      });
    }
    assert.equal(harness.calls(), 0);
    assert.equal(harness.fetchCalls.length, 3);
    for (const { url, init } of harness.fetchCalls) {
      assert.equal(url, 'http://fixture.invalid/api/v1/drivers/session');
      assert.equal(init.headers.Authorization, 'Bearer ' + token);
      assert.equal(init.cache, 'no-store');
      assert.equal(init.redirect, 'error');
      assert.equal(init.method, 'GET');
    }
  }
});

test('driver public entry remains accessible on password-session rejection or unavailability', async () => {
  const token = fixtureToken('DRIVER');
  for (const legacyResponse of [
    undefined,
    () => ({ ok: false, status: 401 }),
    () => ({ ok: false, status: 503 }),
    () => ({ ok: true, json: async () => ({ role: 'DRIVER', driverId: 'fixture-driver', status: 'BLOQUEADO' }) }),
    () => ({ ok: true, json: async () => ({ role: 'DRIVER', driverId: '', status: 'OPERATIVO' }) }),
    () => ({ ok: true, json: async () => ({ role: 'ADVERTISER', driverId: 'fixture-driver', status: 'OPERATIVO' }) }),
    () => ({ ok: true, json: async () => { throw new Error('malformed fixture'); } }),
  ]) {
    const harness = middlewareHarness({ legacyResponse });
    for (const pathname of ['/', '/driver/login', '/login']) {
      assert.deepEqual(await harness.run(pathname, token), { kind: 'next' });
    }
    assert.equal(harness.fetchCalls.length, 3);
    assert.equal(harness.calls(), 0);
  }
  const invalid = middlewareHarness({ env: { INTERNAL_BACKEND_URL: 'file:///fixture' } });
  assert.deepEqual(await invalid.run('/driver/login', token), { kind: 'next' });
  assert.equal(invalid.fetchCalls.length, 0);
});

test('driver canonical entry requires Supabase verification and preserves refreshed cookies', async () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.invalid', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only' };
  const token = fixtureToken('DRIVER');
  const refresh = [{ name: 'sb-fixture-auth-token', value: 'fixture-refreshed', options: { path: '/' } }];
  const valid = middlewareHarness({ env, refresh, supabaseResponse: () => ({
    data: { user: { app_metadata: { role: 'DRIVER' } } }, error: null,
  }) });
  for (const pathname of ['/', '/driver/login', '/login']) {
    const result = await valid.run(pathname, token, true);
    assert.equal(result.kind, 'redirect');
    assert.equal(result.destination, 'http://127.0.0.1:3004/driver/dashboard');
    assert.deepEqual(result.cookies, [{ name: 'sb-fixture-auth-token', value: 'fixture-refreshed',
      path: '/', maxAge: 604800, sameSite: 'lax', secure: false }]);
  }
  assert.equal(valid.fetchCalls.length, 0);
  for (const supabaseResponse of [
    undefined,
    () => ({ data: { user: null }, error: { status: 401 } }),
    () => ({ data: { user: { app_metadata: { role: 'ADVERTISER' } } }, error: null }),
  ]) {
    const harness = middlewareHarness({ env, supabaseResponse });
    for (const pathname of ['/', '/driver/login', '/login']) {
      assert.deepEqual(await harness.run(pathname, token, true), { kind: 'next' });
    }
    assert.equal(harness.calls(), 3);
    assert.equal(harness.fetchCalls.length, 0);
  }
});

test('driver private pages still redirect guests and malformed sessions to login', async () => {
  const harness = middlewareHarness();
  for (const pathname of ['/driver/dashboard', '/driver/earnings', '/driver/profile']) {
    for (const token of [undefined, 'malformed', fixtureToken('ADVERTISER')]) {
      assert.deepEqual(await harness.run(pathname, token), {
        kind: 'redirect', destination: 'http://127.0.0.1:3004/driver/login',
      });
    }
  }
  assert.equal(harness.calls(), 0);
});

test('private password navigation requires a current verified identity', async () => {
  const token = fixtureToken('DRIVER');
  const valid = middlewareHarness({
    legacyResponse: () => ({ ok: true, json: async () => ({ role: 'DRIVER', driverId: 'fixture-driver', status: 'OPERATIVO' }) }),
  });
  assert.deepEqual(await valid.run('/driver/dashboard', token), { kind: 'next' });
  assert.equal(valid.fetchCalls.length, 1);
  assert.equal(valid.calls(), 0);

  for (const legacyResponse of [
    () => ({ ok: false, status: 401 }),
    () => ({ ok: false, status: 403 }),
    () => ({ ok: true, json: async () => ({ role: 'DRIVER', driverId: 'fixture-driver', status: 'BLOQUEADO' }) }),
  ]) {
    const harness = middlewareHarness({ legacyResponse });
    assert.deepEqual(await harness.run('/driver/dashboard', token), {
      kind: 'redirect', destination: 'http://127.0.0.1:3004/driver/login',
    });
  }

  for (const legacyResponse of [
    undefined,
    () => ({ ok: false, status: 429 }),
    () => ({ ok: false, status: 503 }),
    () => ({ ok: true, json: async () => { throw new Error('fixture malformed'); } }),
  ]) {
    const harness = middlewareHarness({ legacyResponse });
    const result = await harness.run('/driver/dashboard', token);
    assert.equal(result.kind, 'unavailable');
    assert.equal(result.status, 503);
    assert.equal(result.headers['Cache-Control'], 'no-store');
    assert.equal(result.cookies, undefined);
  }
});

test('private canonical navigation distinguishes rejection and temporary failure', async () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.invalid', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only' };
  const token = fixtureToken('DRIVER');
  const valid = middlewareHarness({ env, supabaseResponse: () => ({
    data: { user: { app_metadata: { role: 'DRIVER' } } }, error: null,
  }) });
  assert.deepEqual(await valid.run('/driver/dashboard', token, true), { kind: 'next' });
  assert.equal(valid.calls(), 1);
  for (const supabaseResponse of [
    () => ({ data: { user: null }, error: { status: 401 } }),
    () => ({ data: { user: null }, error: null }),
    () => ({ data: { user: { app_metadata: { role: 'ADVERTISER' } } }, error: null }),
  ]) {
    const harness = middlewareHarness({ env, supabaseResponse });
    assert.deepEqual(await harness.run('/driver/dashboard', token, true), {
      kind: 'redirect', destination: 'http://127.0.0.1:3004/driver/login',
    });
    assert.equal(harness.fetchCalls.length, 0);
  }
  for (const supabaseResponse of [
    undefined,
    () => ({ data: { user: null }, error: { status: 503 } }),
    () => ({ data: { user: null }, error: { status: 0 } }),
  ]) {
    const harness = middlewareHarness({ env, supabaseResponse });
    const result = await harness.run('/driver/dashboard', token, true);
    assert.equal(result.kind, 'unavailable');
    assert.equal(result.status, 503);
    assert.equal(result.headers['Cache-Control'], 'no-store');
    assert.equal(result.cookies, undefined);
    assert.equal(harness.fetchCalls.length, 0);
  }
});

test('driver legal pages remain public without exposing arbitrary descendants', async () => {
  const harness = middlewareHarness();
  for (const pathname of ['/politica-de-cookies', '/politica-de-privacidad', '/terminos-de-servicio', '/aviso-legal']) {
    assert.equal((await harness.run(pathname)).kind, 'next');
    assert.equal((await harness.run(`${pathname}/private`)).kind, 'redirect');
  }
  assert.equal(harness.calls(), 0);
});

test('the landing logo is public without exposing arbitrary SVG or descendants', async () => {
  const harness = middlewareHarness();
  assert.equal((await harness.run('/tad-logo-dark-mode.svg')).kind, 'next');
  for (const pathname of ['/tad-logo-dark-mode.svg/private', '/private.svg']) {
    assert.equal((await harness.run(pathname)).kind, 'redirect');
  }
});

function appHarness() {
  const importLog = [];
  const dynamicTypes = [];
  const loaders = [];
  const CookieBanner = () => null;
  const ConsentAnalytics = () => null;
  const jsx = (type, props) => ({ type, props: props || {} });
  const App = loadTs('apps/driver/pages/_app.tsx', { importLog, imports: {
    '../styles/globals.css': {},
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
    'next/dynamic': { __esModule: true, default: loader => {
      loaders.push(loader);
      const DeferredPrivateApp = () => { throw new Error('Private rendering was not requested by this unit test.'); };
      dynamicTypes.push(DeferredPrivateApp);
      return DeferredPrivateApp;
    } },
    '@tad/ui/components/CookieBanner': { __esModule: true, default: CookieBanner },
    '@tad/ui/components/ConsentAnalytics': { ConsentAnalytics },
  } }).default;
  return { App, importLog, dynamicTypes, loaders, CookieBanner, ConsentAnalytics };
}

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== 'object') return [];
  return [node, ...nodes(node.props?.children)];
}

test('driver public app root renders page and consent without loading private providers', () => {
  const harness = appHarness();
  const Page = () => null;
  const pageProps = { fixture: 'public' };
  const tree = nodes(harness.App({ Component: Page, pageProps, router: { pathname: '/' } }));
  assert.equal(tree.filter(node => node.type === Page).length, 1);
  assert.deepEqual(tree.find(node => node.type === Page).props, pageProps);
  assert.equal(tree.filter(node => node.type === harness.CookieBanner).length, 1);
  assert.equal(tree.find(node => node.type === harness.CookieBanner).props.settingsPlacement, 'inline');
  assert.equal(tree.filter(node => node.type === harness.ConsentAnalytics).length, 1);
  assert.equal(tree.find(node => node.type === harness.ConsentAnalytics).props.landingRole, 'driver');
  assert.equal(tree.some(node => harness.dynamicTypes.includes(node.type)), false);
  assert.equal(harness.importLog.some(name => name.includes('PrivateDriverApp')), false);
  assert.equal(harness.importLog.includes('@tad/ui'), false);
  assert.equal(harness.importLog.some(name => /supabase|mobile-gateway|query|Notification|logging/.test(name)), false);
  assert.equal(harness.loaders.length, 1, 'Private shell should have one deferred import.');
});

test('driver non-root app routes delegate the original props to the deferred private shell', () => {
  const harness = appHarness();
  const Page = () => null;
  for (const pathname of ['/driver/dashboard', '/driver/login', '/register', '/politica-de-cookies']) {
    const props = { Component: Page, pageProps: { fixture: pathname }, router: { pathname } };
    const tree = nodes(harness.App(props));
    const delegated = tree.find(node => harness.dynamicTypes.includes(node.type));
    assert.ok(delegated, `Delegate ${pathname} to the existing shell.`);
    assert.equal(delegated.props.Component, Page);
    assert.equal(delegated.props.router, props.router);
    assert.equal(delegated.props.pageProps, props.pageProps);
    assert.equal(tree.some(node => node.type === harness.CookieBanner), false,
      'The existing private shell owns its consent UI.');
  }
  assert.equal(harness.importLog.some(name => name.includes('PrivateDriverApp')), false,
    'Creating a deferred element must not synchronously evaluate its loader.');
});

test('driver index reexports the dedicated landing component', () => {
  const Landing = () => null;
  const importLog = [];
  const index = loadTs('apps/driver/pages/index.tsx', { importLog,
    resolveImport(name) {
      assert.match(name, /components\/landing\/DriverLandingPage$/);
      return { __esModule: true, default: Landing };
    },
  });
  assert.equal(index.default, Landing);
  assert.equal(importLog.length, 1);
});

function landingHarness(env = {}) {
  const jsx = (type, props) => ({ type, props: props || {} });
  const Image = () => null;
  const EarningsLab = () => null;
  const events = [];
  const taxiImage = { src: '/_next/static/media/tad-driver-taxi-headrest.fixture.png',
    width: 1536, height: 1024 };
  const imports = {
    react: { useState: initial => [initial, () => {}] },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
    'next/head': { __esModule: true, default: () => null },
    'next/image': { __esModule: true, default: Image },
    'lucide-react': new Proxy({}, { get: () => () => null }),
    './driver-landing.module.css': { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) },
    './DriverEarningsLab': { __esModule: true, default: EarningsLab },
    '@tad/services/cookie-consent': { trackAnalyticsEvent: (name, data) => events.push({ name, data }) },
    '../../public/tad-driver-taxi-headrest.png': { __esModule: true, default: taxiImage },
    '../../public/tad-driver-passenger-cabin-v1.webp': {
      __esModule: true, default: { src: '/_next/static/media/tad-driver-passenger-cabin-v1.fixture.webp', width: 1200, height: 800 },
    },
  };
  const Landing = loadTs('apps/driver/components/landing/DriverLandingPage.tsx', { imports, env }).default;
  return { tree: nodes(Landing()), Image, EarningsLab, taxiImage, events };
}

test('driver landing uses native links so hovering cannot prefetch private pages', () => {
  const { tree } = landingHarness();
  const linkedNodes = tree.filter(node => typeof node.props.href === 'string');
  for (const link of linkedNodes) {
    if (link.type === 'link') assert.equal(link.props.rel, 'canonical');
    else assert.equal(link.type, 'a');
  }
  for (const destination of ['/driver/login', '/politica-de-privacidad', '/terminos-de-servicio', '/politica-de-cookies', '/aviso-legal']) {
    assert.ok(linkedNodes.some(node => node.props.href === destination), destination);
  }
  assert.ok(linkedNodes.some(node => node.props.href === 'https://tad.anunciante.ibusiness.com.do/'),
    'Drivers can reach the advertiser experience without a third public profile.');
  assert.equal(linkedNodes.some(node => node.props.href === '/register'), false);
});

test('driver login links report exact bounded CTA placements without changing routes', () => {
  const { tree, events } = landingHarness();
  const links = tree.filter(node => node.type === 'a' && node.props.href === '/driver/login');
  assert.equal(links.length, 3);
  for (const link of links) {
    assert.equal(typeof link.props.onClick, 'function');
    link.props.onClick();
  }
  assert.deepEqual(JSON.parse(JSON.stringify(events)), ['header', 'final', 'footer'].map(placement => ({
    name: 'cta_clicked', data: { role: 'driver', destination: 'driver_login', placement },
  })));
});

test('driver calculator links report bounded placements and retain mobile disclosure behavior', () => {
  const { tree, events } = landingHarness();
  const links = tree.filter(node => node.type === 'a' && node.props.href === '#calculadora');
  assert.equal(links.length, 4);
  let closed = 0;
  const event = { currentTarget: { closest: selector => {
    assert.equal(selector, 'details');
    return { removeAttribute: name => { assert.equal(name, 'open'); closed++; } };
  } } };
  for (const link of links) {
    assert.equal(typeof link.props.onClick, 'function');
    link.props.onClick(event);
  }
  assert.equal(closed, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(events)), ['header', 'header', 'hero', 'benefits'].map(placement => ({
    name: 'cta_clicked', data: { role: 'driver', destination: 'driver_lab', placement },
  })));
});

test('driver hero renders the local approved PNG through next/image with intrinsic dimensions and priority', () => {
  const { tree, Image, taxiImage } = landingHarness();
  const hero = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'hero-title');
  const [intro, visual, opportunityChoices] = hero.props.children;
  assert.equal(intro.type, 'div', 'Lead copy must be first in reading order.');
  assert.equal(typeof visual.type, 'function', 'The approved taxi follows the intro.');
  assert.equal(opportunityChoices.type, 'div', 'Opportunity chapters follow the taxi.');
  assert.ok(nodes(opportunityChoices).some(node =>
    node.type === 'ul' &&
    node.props['aria-label'] === 'Explora las tres oportunidades para conductores'),
    'Three opportunities remain directly interactive and visible after the taxi.');
  const lead = nodes(intro).find(node => node.type === 'p' &&
    typeof node.props.children === 'string' && node.props.children.includes('publicidad digital'));
  assert.ok(lead, 'The acquisition intro must explain the physical service before the image.');
  assert.match(lead.props.children, /pantalla para tus pasajeros/);
  assert.match(lead.props.children, /campañas elegibles, ventas publicitarias aprobadas y conductores referidos activados/);
  const title = nodes(intro).find(node => node.type === 'h1');
  assert.equal(title.props.children[0], 'Tus viajes pueden generar');
  assert.equal(nodes(title).find(node => node.type === 'span').props.children, 'ingresos adicionales.');
  assert.ok(nodes(opportunityChoices).some(node =>
    node.type === 'h2' && node.props.children === 'Tres formas de participar'));
  const visualTree = nodes(visual.type(visual.props));
  assert.match(visualTree.find(node => node.type === 'figcaption').props.children, /detrás del reposacabezas del copiloto/);
  const images = visualTree.filter(node => node.type === Image);
  assert.equal(images.length, 1, 'Use one taxi image; the asset already includes its screen callout.');
  const image = images[0].props;
  assert.ok(image.src === taxiImage, 'Preserve the static import so Next emits a public media file.');
  assert.equal(image.width, taxiImage.width);
  assert.equal(image.height, taxiImage.height);
  assert.equal(image.priority, true);
  assert.equal(image.sizes, '(max-width: 580px) calc(100vw - 36px), (max-width: 664px) calc(100vw - 64px), (max-width: 800px) 600px, (max-width: 1100px) calc(-29px + 44vw), (max-width: 1280px) calc(-36px + 44vw), 530px');
  // Exercise the installed Next image generator, not the JSX stub. The slot
  // expression must not expose thumbnail candidates for the full hero image.
  const { getImageProps } = require('../apps/driver/node_modules/next/image');
  const { props: generated } = getImageProps({ ...image, src: taxiImage.src });
  const widths = generated.srcSet.split(',').map(candidate => Number(candidate.trim().match(/(\d+)w$/)?.[1]));
  assert.ok(widths.length > 1 && widths.every(width => Number.isFinite(width) && width >= 256),
    'Hero srcset must exclude thumbnail candidates.');
  assert.match(image.alt, /taxi gris/i);
  assert.match(image.alt, /detrás del reposacabezas del copiloto/i);
  assert.match(image.alt, /pasajeros/i);
  const asset = fs.readFileSync(path.resolve(__dirname, '../apps/driver/public/tad-driver-taxi-headrest.png'));
  assert.deepEqual([...asset.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(asset.readUInt32BE(8), 13, 'PNG must start with its complete IHDR chunk.');
  assert.equal(asset.toString('ascii', 12, 16), 'IHDR');
  assert.equal(asset.readUInt32BE(16), image.width, 'The rendered width must match the actual PNG IHDR.');
  assert.equal(asset.readUInt32BE(20), image.height, 'The rendered height must match the actual PNG IHDR.');
  assert.equal(asset.readUInt32BE(asset.length - 12), 0);
  assert.equal(asset.toString('ascii', asset.length - 8, asset.length - 4), 'IEND',
    'The checked-in PNG must include its final chunk.');
});

test('driver opportunity selectors have distinct decorative icons and unchanged accessible labels', () => {
  const { tree } = landingHarness();
  const choices = tree.find(node => node.type === 'ul' &&
    node.props['aria-label'] === 'Explora las tres oportunidades para conductores');
  const buttons = nodes(choices).filter(node => node.type === 'button');
  assert.deepEqual(buttons.map(button => button.props.children[1]), ['Pantalla', 'Ventas', 'Referidos']);
  assert.deepEqual(buttons.map(button => button.props['aria-pressed']), [true, false, false]);
  for (const button of buttons) {
    assert.equal(button.props['aria-controls'], 'driver-channel-summary');
    assert.equal(button.props.children[0].props['aria-hidden'], 'true');
    assert.equal(typeof button.props.children[0].type, 'function');
  }
  const source = fs.readFileSync(path.resolve(__dirname, '../apps/driver/components/landing/DriverLandingPage.tsx'), 'utf8');
  for (const [label, icon] of [['Pantalla', 'MonitorPlay'], ['Ventas', 'FileText'], ['Referidos', 'UserRound']]) {
    assert.ok(source.includes('label: "' + label + '",\n    icon: ' + icon + ','));
  }
  const css = fs.readFileSync(path.resolve(__dirname, '../apps/driver/components/landing/driver-landing.module.css'), 'utf8');
  assert.match(css, /\.heroVisualSteps li:not\(:last-child\)::after \{[\s\S]*?pointer-events: none;/);
});

test('driver opportunity journeys show three readable steps with decorative icons', () => {
  const { tree } = landingHarness();
  const hero = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'hero-title');
  const journey = nodes(hero).find(node => typeof node.type === 'function' && node.props.channel === 'screen');
  assert.ok(journey);
  for (const [channel, labels] of [
    ['screen', ['Pantalla en el taxi', 'Campañas elegibles', 'Actividad validada']],
    ['sales', ['Contactas una marca', 'Venta aprobada', 'Comisión validada']],
    ['referrals', ['Invitas a un taxista', 'Conductor activado', 'Bono validado']],
  ]) {
    const list = journey.type({ channel });
    assert.equal(list.type, 'ol');
    assert.equal(list.props['data-channel'], channel);
    const steps = nodes(list).filter(node => node.type === 'li');
    assert.equal(steps.length, 3);
    assert.deepEqual(steps.map(step => step.props.children[1].props.children), labels);
    for (const step of steps) {
      const top = step.props.children[0];
      assert.equal(top.props['aria-hidden'], 'true');
      assert.equal(typeof top.props.children[0].type, 'function');
    }
  }
  const css = fs.readFileSync(path.resolve(__dirname, '../apps/driver/components/landing/driver-landing.module.css'), 'utf8');
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)\s*\{\s*\.heroVisualSteps li\s*\{ animation: tadJourneyStepIn 180ms ease-out; /);
  const animation = css.match(/@keyframes tadJourneyStepIn \{[\s\S]*?\n\}/);
  assert.ok(animation);
  assert.doesNotMatch(animation[0], /opacity/);
});

test('driver landing gates canonical registration links and preserves disabled-mode destinations', () => {
  for (const [value, enabled] of [[undefined, false], ['false', false], ['true', true]]) {
    const { tree, EarningsLab } = landingHarness({ NEXT_PUBLIC_LANDING_SIGNUP_ENABLED: value });
    assert.equal(tree.find(node => node.type === EarningsLab).props.signupEnabled, enabled);
    const hero = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'hero-title');
    const links = nodes(hero).filter(node => node.type === 'a');
    assert.equal(links[0].props.href, '#calculadora');
    assert.equal(links[1].props.href, enabled ? '/register' : '#condiciones');
    const closing = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'closing-title');
    const closingLinks = nodes(closing).filter(node => node.type === 'a');
    assert.equal(closingLinks[0].props.href, enabled ? '/register' : '#como-participar');
    assert.equal(closingLinks[1].props.href, '/driver/login');
  }
});

test('driver participation events reflect actual gated destinations in both build modes', () => {
  for (const [value, enabled] of [[undefined, false], ['false', false], ['true', true]]) {
    const { tree, events } = landingHarness({ NEXT_PUBLIC_LANDING_SIGNUP_ENABLED: value });
    const links = tree.filter(node => node.type === 'a' && ['#como-participar', '#condiciones', '/register'].includes(node.props.href));
    assert.equal(links.length, 5);
    let closed = 0;
    const event = { currentTarget: { closest: selector => {
      assert.equal(selector, 'details');
      return { removeAttribute: name => { assert.equal(name, 'open'); closed++; } };
    } } };
    const expected = [
      ['driver_participation', 'header'],
      ['driver_participation', 'header'],
      [enabled ? 'driver_signup' : 'driver_conditions', 'hero'],
      ['driver_conditions', 'process'],
      [enabled ? 'driver_signup' : 'driver_participation', 'final'],
    ];
    const destinations = { '#como-participar': 'driver_participation', '#condiciones': 'driver_conditions', '/register': 'driver_signup' };
    for (const [index, link] of links.entries()) {
      assert.equal(destinations[link.props.href], expected[index][0]);
      assert.equal(typeof link.props.onClick, 'function');
      link.props.onClick(event);
    }
    assert.equal(closed, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(events)), expected.map(([destination, placement]) => ({
      name: 'cta_clicked', data: { role: 'driver', destination, placement },
    })));
  }
});

test('driver passenger scene reuses the local cabin image without hero priority', () => {
  const { tree, Image } = landingHarness();
  const benefits = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'benefits-title');
  const scene = nodes(benefits).find(node => node.type === 'figure' && 'data-driver-passenger-scene' in node.props);
  assert.ok(scene);
  const sectionNodes = nodes(benefits);
  const chapters = sectionNodes.filter(node => node.type === 'article' && 'data-driver-benefit-chapter' in node.props);
  assert.equal(chapters.length, 3);
  assert.ok(chapters.every(chapter => sectionNodes.indexOf(chapter) < sectionNodes.indexOf(scene)),
    'Present the three earning chapters before the below-the-fold cabin proof.');
  const next = sectionNodes.find(node => node.type === 'a' && node.props.href === '#calculadora');
  assert.ok(next && sectionNodes.indexOf(scene) < sectionNodes.indexOf(next));
  const image = nodes(scene).find(node => node.type === Image);
  assert.match(image.props.src.src, /tad-driver-passenger-cabin-v1/);
  assert.equal(image.props.loading, 'lazy');
  assert.equal(image.props.unoptimized, true, 'Serve the already optimized WebP as a stable local source.');
  assert.equal(image.props.sizes, undefined);
  assert.notEqual(image.props.priority, true);
  assert.match(image.props.alt, /asiento trasero.*reposacabezas del copiloto/);
  assert.match(JSON.stringify(scene), /Imagen ilustrativa/);
  const root = path.resolve(__dirname, '..');
  const asset = fs.readFileSync(path.join(root, 'apps/driver/public/tad-driver-passenger-cabin-v1.webp'));
  assert.deepEqual(asset, fs.readFileSync(path.join(root, 'apps/advertiser/public/tad-cabin-desktop-v3.webp')));
  assert.ok(asset.length < 100_000);
  const css = fs.readFileSync(path.join(root, 'apps/driver/components/landing/driver-landing.module.css'), 'utf8');
  const animation = css.match(/@keyframes tadPassengerCaptionIn \{[\s\S]*?\n\}/);
  assert.ok(animation);
  assert.doesNotMatch(animation[0], /opacity|visibility|display/);
});

test('driver benefit chapters lead to the existing calculator without extra registration links', () => {
  const { tree, EarningsLab } = landingHarness();
  const benefits = tree.find(node => node.type === 'section' && node.props['aria-labelledby'] === 'benefits-title');
  const cards = nodes(benefits).filter(node => node.type === 'article');
  assert.equal(cards.length, 3);
  const labels = cards.map(card => nodes(card).find(node => node.props.className === 'benefitChapter').props.children);
  assert.deepEqual(labels, ['01 · TU TAXI', '02 · TRES OPORTUNIDADES', '03 · TU DECISIÓN']);
  assert.deepEqual(nodes(benefits).filter(node => node.type === 'a').map(node => node.props.href), ['#calculadora']);
  assert.ok(tree.indexOf(benefits) < tree.findIndex(node => node.type === EarningsLab));
  const css = fs.readFileSync(path.resolve(__dirname, '../apps/driver/components/landing/driver-landing.module.css'), 'utf8');
  assert.match(css, /@supports \(animation-timeline: view\(\)\) \{\s*@media \(prefers-reduced-motion: no-preference\)/);
  const animation = css.match(/@keyframes tadBenefitScrollIn \{[\s\S]*?\n\}/);
  assert.ok(animation);
  assert.doesNotMatch(animation[0], /opacity|visibility/);
});

test('driver preview applies the absolute 15-ad cap and models three streams separately', () => {
  const { previewDriverEarnings } = loadTs('apps/driver/lib/earningsPreview.ts');
  assert.deepEqual(previewDriverEarnings(8, 2, 3), {
    ads: 8, sales: 2, referrals: 3,
    screenAdsRD: 4000, salesRD: 1000, referralsRD: 1500,
    recurringMonthlyExampleRD: 4000, oneTimeEventsExampleRD: 2500,
    illustrativeTotalRD: 6500,
  });
  assert.equal(previewDriverEarnings(15, 0, 0).illustrativeTotalRD, 7500);
  assert.equal(previewDriverEarnings(100, 0, 0).illustrativeTotalRD, 7500);
  assert.equal(previewDriverEarnings(100, 1, 1).illustrativeTotalRD, 8500);
  for (const value of [NaN, Infinity, -Infinity, -8]) {
    assert.equal(previewDriverEarnings(value, value, value).illustrativeTotalRD, 0);
  }
  assert.equal(previewDriverEarnings(2.9, 1.5, 1.5).illustrativeTotalRD, 2000);
});

test('public driver calculator and onboarding reuse the same earnings helper', () => {
  const read = relativePath => fs.readFileSync(path.resolve(__dirname, '..', relativePath), 'utf8');
  assert.match(read('apps/driver/components/landing/DriverEarningsLab.tsx'), /previewDriverEarnings\(ads, sales, referrals\)/);
  assert.match(read('apps/driver/pages/driver/onboarding.tsx'), /previewDriverEarnings\(\s*campaigns,\s*approvedSales,\s*referredDrivers,?\s*\)/);
  const step = read('apps/driver/components/onboarding/EarningsCalculatorStep.tsx');
  assert.match(step, /max=\{15\}/);
  assert.match(step, /Ventas aprobadas de publicidad/);
  assert.match(step, /Conductores referidos activados/);
  assert.doesNotMatch(step, /ROI estimado|Total Mensual Estimado/);
});

test('legacy driver onboarding does not collect financial details or claim referral attribution', () => {
  const jsx = (type, props) => ({ type, props: props || {} });
  const Head = () => null;
  const importLog = [];
  const Page = loadTs('apps/driver/pages/onboarding/index.tsx', {
    importLog,
    imports: {
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
      'next/head': { __esModule: true, default: Head },
    },
  }).default;
  const rendered = Page();
  const tree = nodes(rendered);
  assert.equal(tree.filter(node => ['form', 'input', 'select', 'textarea', 'button'].includes(node.type)).length, 0);
  assert.deepEqual(tree.filter(node => node.type === 'a').map(node => node.props.href), ['/', '/driver/login']);
  assert.match(JSON.stringify(rendered), /no registra ni valida el referido/);
  assert.equal(importLog.some(name => /WalletSetup|HardwarePairing|FleetProfile|dynamic/.test(name)), false);
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'apps/driver/pages/onboarding/index.tsx'), 'utf8');
  assert.doesNotMatch(source, /console\.|accountNumber|WalletSetupData|fetch\(|axios/);
});

test('legacy driver onboarding remains protected from guest access', async () => {
  const harness = middlewareHarness();
  assert.deepEqual(await harness.run('/onboarding?ref=fixture-referral'), {
    kind: 'redirect', destination: 'http://127.0.0.1:3004/driver/login',
  });
  assert.equal(harness.calls(), 0);
});


test('driver login failure diagnostics exclude request credentials and preserve user messages', async () => {
  const getErrorResponse = loadTs('apps/driver/lib/error-response.ts').getErrorResponse;
  const cases = [
    [401, 401, 'Teléfono o contraseña incorrectos.'],
    [403, 403, 'Teléfono o contraseña incorrectos.'],
    [402, 402, 'Suscripción Pendiente. Contacta a soporte.'],
    [503, 503, 'Error de conexión con el servidor. Intenta de nuevo.'],
    [undefined, null, 'Error de conexión con el servidor. Intenta de nuevo.'],
    ['fixture-sensitive-status', null, 'Error de conexión con el servidor. Intenta de nuevo.'],
    [401.5, null, 'Error de conexión con el servidor. Intenta de nuevo.'],
    [999, null, 'Error de conexión con el servidor. Intenta de nuevo.'],
  ];
  for (const [status, expectedStatus, message] of cases) {
    const hooks = [];
    let cursor = 0;
    let posts = 0;
    const logs = [];
    const credentials = { phone: 'fixture-phone', password: 'fixture-password' };
    const failure = {
      config: { data: JSON.stringify(credentials), headers: { Authorization: 'fixture-token' } },
      message: 'fixture-sensitive-message',
      ...(status === undefined ? {} : { response: { status, data: { detail: 'fixture-sensitive-response' } } }),
    };
    const react = {
      useState(initial) {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], value => { hooks[index] = value; }];
      },
      useEffect() {},
    };
    const jsx = (type, props) => ({ type, props: props || {} });
    const Login = loadTs('apps/driver/pages/driver/login.tsx', {
      console: { error: (...args) => logs.push(args) },
      imports: {
        '@tad/ui/components/TADLogo': { TADLogo: 'TADLogo' },
        '@/lib/error-response': { getErrorResponse },
        '@tad/services/session-cookies': { writeAccessTokenCookie() { throw new Error('Unexpected session'); } },
        react,
        'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
        'next/router': { useRouter: () => ({ replace() { throw new Error('Unexpected navigation'); } }) },
        'next/head': { default: 'Head' },
        'next/link': { default: 'Link' },
        axios: { async post(url, body, options) {
          posts++;
          assert.equal(url, '/api/proxy/drivers/login');
          assert.deepEqual(body, credentials);
          assert.deepEqual(options, { withCredentials: true });
          throw failure;
        } },
        'lucide-react': Object.fromEntries(['Eye', 'EyeOff', 'AlertCircle', 'X', 'LogIn'].map(name => [name, name])),
        '@tad/ui': { ErrorBoundary: 'ErrorBoundary', GoogleSignInButton: 'GoogleSignInButton' },
        '@tad/services': { PORTAL_CONFIGS: { DRIVER: {} } },
      },
    }).default;
    const render = () => { cursor = 0; return nodes(Login()); };
    let tree = render();
    tree.find(node => node.props?.id === 'login-phone').props.onChange({ target: { value: credentials.phone } });
    tree.find(node => node.props?.id === 'login-password').props.onChange({ target: { value: credentials.password } });
    tree = render();
    await tree.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
    tree = render();
    assert.equal(posts, 1);
    assert.deepEqual(logs, [['Driver login failed', { status: expectedStatus }]]);
    assert.doesNotMatch(JSON.stringify(logs), /fixture-/);
    assert.ok(tree.some(node => node.type === 'p' && node.props.children === message));
    assert.equal(tree.find(node => node.type === 'button' && node.props.type === 'submit').props.disabled, false);
  }
});

function hubHarness({ owner = 'fixture-B', cachedOwner = 'fixture-A', reply, session = null } = {}) {
  const values = new Map([
    ['tad_driver_token', 'fixture-only'],
    ['tad_driver_user', JSON.stringify({ role: 'DRIVER', entityId: owner })],
    ['TAD_DRIVER_HUB_CACHE', JSON.stringify({ driverId: cachedOwner, balance: 100 })],
    ['fixture-offline-queue', 'untouched'],
  ]);
  const state = [];
  const refs = [];
  const effects = [];
  let stateIndex = 0;
  let refIndex = 0;
  const storage = { getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value) };
  const api = { get: async () => reply() };
  const hook = loadTs('apps/driver/hooks/useDriverHub.ts', {
    window: {}, localStorage: storage, setInterval: () => 1, clearInterval: () => {},
    imports: {
      '@tad/services': { __esModule: true, default: api, getErrorMessage: () => 'fixture error' },
      '@tad/ui': { useAuth: () => ({ session }) },
      '../lib/error-response': { getErrorResponse: error => error?.response },
      react: {
        useState(initial) {
          const index = stateIndex++;
          if (!(index in state)) state[index] = initial;
          return [state[index], value => { state[index] = value; }];
        },
        useRef(initial) {
          const index = refIndex++;
          if (!(index in refs)) refs[index] = { current: initial };
          return refs[index];
        },
        useCallback: callback => callback,
        useEffect: effect => effects.push(effect),
      },
    },
  }).useDriverHub;
  const render = () => { stateIndex = 0; refIndex = 0; return hook(); };
  return { render, values, mount: () => effects.shift()() };
}

test('driver hub recovers only its own snapshot on recoverable connection errors', async () => {
  const reply = () => { throw { code: 'ERR_NETWORK' }; };
  for (const cachedOwner of ['fixture-A', 'fixture-B']) {
    const h = hubHarness({ cachedOwner, reply });
    const first = h.render();
    const cleanup = h.mount();
    await first.refresh();
    const result = h.render();
    assert.equal(result.data?.driverId ?? null, cachedOwner === 'fixture-B' ? 'fixture-B' : null);
    assert.equal(result.isLocalMode, cachedOwner === 'fixture-B');
    assert.equal(h.values.get('fixture-offline-queue'), 'untouched');
    cleanup();
  }
});

test('driver hub does not restore cached data after explicit API rejection', async () => {
  for (const status of [401, 402, 403, 404]) {
    const h = hubHarness({ cachedOwner: 'fixture-B', reply: () => { throw { response: { status } }; } });
    const first = h.render();
    const cleanup = h.mount();
    await first.refresh();
    const result = h.render();
    assert.equal(result.data, null);
    assert.equal(result.isLocalMode, false);
    cleanup();
  }
});

test('driver hub discards a late snapshot after the local identity changes', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const h = hubHarness({ cachedOwner: 'fixture-B', reply: () => pending });
  const first = h.render();
  const cleanup = h.mount();
  const request = first.refresh();
  h.values.set('tad_driver_user', JSON.stringify({ role: 'DRIVER', entityId: 'fixture-C' }));
  assert.equal(h.render().data, null);
  release({ data: { driverId: 'fixture-B', balance: 999 } });
  await request;
  assert.equal(h.render().data, null);
  assert.equal(JSON.parse(h.values.get('TAD_DRIVER_HUB_CACHE')).balance, 100);
  assert.equal(h.values.get('fixture-offline-queue'), 'untouched');
  cleanup();
});

function queryScopeHarness() {
  const values = new Map([['fixture-offline-queue', 'untouched']]);
  const storage = { getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value) };
  const persisters = [];
  const clients = [];
  let session = null;
  const component = () => null;
  const jsx = (type, props, key) => ({ type, props: props || {}, key });
  const AuthProvider = component;
  const QueryClientProvider = () => null;
  const PersistQueryClientProvider = () => null;
  const app = loadTs('apps/driver/components/app/PrivateDriverApp.tsx', {
    window: { localStorage: storage },
    imports: {
      'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: Symbol('Fragment') },
      react: { useState: initializer => [initializer(), () => {}], useEffect() {} },
      '@tad/ui': { AuthProvider, useAuth: () => ({ session }), useAntigravity() {},
        CookieBanner: component, ConsentAnalytics: component },
      '@tanstack/react-query': { QueryClientProvider, QueryClient: class {
        constructor(options) { this.options = options; clients.push(this); }
      } },
      '@tanstack/react-query-persist-client': { PersistQueryClientProvider },
      '@tanstack/query-sync-storage-persister': { createSyncStoragePersister(options) {
        persisters.push(options); return options;
      } },
      sonner: { Toaster: component },
      '@tad/logging': { logger: null },
      '@/contexts/NotificationContext': { NotificationProvider: component },
      '@/components/Notifications/NotificationToast': { NotificationToast: component },
      '@/components/Notifications/NotificationCenter': { NotificationCenter: component },
    },
  }).default;
  const tree = app({ Component: component, pageProps: {}, router: { pathname: '/driver/dashboard' } });
  const auth = tree.props.children.find(node => node.type === AuthProvider);
  assert.ok(auth);
  const scoped = auth.props.children;
  return {
    values, persisters, clients, QueryClientProvider, PersistQueryClientProvider,
    select(id, entityId, role = 'DRIVER') {
      session = id ? { user: { id, app_metadata: { role, entityId } } } : null;
      return scoped.type(scoped.props);
    },
    mount(root) { return root.type(root.props); },
  };
}

test('driver query providers partition persistent and in-memory state by identity', () => {
  const h = queryScopeHarness();
  const a = h.select('auth-A', 'fixture-A');
  const pa = h.mount(a);
  const b = h.select('auth-B', 'fixture-B');
  const pb = h.mount(b);
  assert.notEqual(a.key, b.key);
  assert.notEqual(pa.props.client, pb.props.client);
  assert.equal(pa.type, h.PersistQueryClientProvider);
  assert.equal(pb.type, h.PersistQueryClientProvider);
  assert.notEqual(h.persisters[0].key, h.persisters[1].key);
  assert.ok(h.persisters.every(p => p.key.startsWith('TAD_DRIVER_QUERY_V2:')));
  assert.equal(h.select('auth-B', 'fixture-B').key, b.key);
  const guest = h.mount(h.select(null, null));
  assert.equal(guest.type, h.QueryClientProvider);
  assert.equal(h.persisters.length, 2);
  assert.equal(h.values.get('fixture-offline-queue'), 'untouched');
});

test('driver query persistence is limited to the known successful local draft', () => {
  const h = queryScopeHarness();
  const root = h.mount(h.select('auth-A', 'fixture-A'));
  const { shouldDehydrateQuery, shouldDehydrateMutation } = root.props.persistOptions.dehydrateOptions;
  assert.equal(shouldDehydrateQuery({ queryKey: ['onboarding-fleet'], state: { status: 'success' } }), true);
  for (const queryKey of [['wallet'], ['drivers'], ['onboarding-fleet', 'other']]) {
    assert.equal(shouldDehydrateQuery({ queryKey, state: { status: 'success' } }), false);
  }
  assert.equal(shouldDehydrateQuery({ queryKey: ['onboarding-fleet'], state: { status: 'pending' } }), false);
  assert.equal(shouldDehydrateMutation({ state: { isPaused: true } }), false);
  h.values.set('tad_driver_token', 'fixture-only');
  h.values.set('tad_driver_user', JSON.stringify({ role: 'DRIVER', entityId: 'fixture-B' }));
  assert.equal(h.mount(h.select('auth-A', 'fixture-A')).type, h.QueryClientProvider);
  assert.equal(h.mount(h.select(null, null)).type, h.QueryClientProvider);
  assert.equal(h.mount(h.select('auth-B', 'fixture-B', 'ADMIN')).type, h.QueryClientProvider);
  assert.equal(h.persisters.length, 1);
});

test('gateway preserves durable queues when a device cannot initialize', () => {
  const point = { latitude: 19.45, longitude: -70.69, speed: 0,
    timestamp: '2026-11-22T01:00:00.000Z' };
  const firstKey = 'tad_gps_batch_device:fixture-A';
  const secondKey = 'tad_gps_batch_device:fixture-B';
  const previous = JSON.stringify([point]);
  const values = new Map([[firstKey, previous], [secondKey, 'unreadable fixture'],
    ['tad_gps_batch', 'legacy fixture']]);
  const writes = [];
  const calls = [];
  let watch = 0;
  const navigator = { onLine: true, geolocation: {
    watchPosition: () => ++watch, clearWatch() {},
  } };
  const gateway = loadTs('packages/services/mobile-gateway.ts', {
    window: { addEventListener() {}, removeEventListener() {} },
    navigator,
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { writes.push(key); values.set(key, value); },
    },
    setInterval: () => 1, clearInterval() {},
    console: { warn() {} },
    fetch: async (...args) => { calls.push(args); throw new Error('No real upload permitted'); },
    imports: { './mobile-gateway-contract': loadTs('packages/services/mobile-gateway-contract.ts') },
  });
  const credential = { deviceId: 'fixture-B', driverId: 'fixture-driver', deviceToken: 'fixture-only' };
  try {
    gateway.startTadTracking('fixture-A', '/fixture');
    assert.equal(gateway.getGatewayState().deviceId, 'fixture-A');
    assert.equal(gateway.getGatewayState().batchSize, 1);

    gateway.startTadTracking('fixture-B', '/fixture');
    assert.equal(gateway.getGatewayState().status, 'GPS_ERROR');
    assert.equal(gateway.getGatewayState().deviceId, null);
    assert.equal(gateway.getGatewayState().batchSize, 0);
    assert.equal(gateway.authorizeTadTracking(credential), false);
    assert.equal(calls.length, 0);
    assert.equal(writes.length, 0);
    assert.equal(values.get(firstKey), previous);
    assert.equal(values.get(secondKey), 'unreadable fixture');
    assert.equal(values.get('tad_gps_batch'), 'legacy fixture');

    // Recovery is explicit: only a readable queue can activate a device.
    values.set(secondKey, JSON.stringify([{ ...point, speed: 12 }]));
    navigator.onLine = false;
    gateway.startTadTracking('fixture-B', '/fixture');
    assert.equal(gateway.getGatewayState().deviceId, 'fixture-B');
    assert.equal(gateway.getGatewayState().batchSize, 1);
    assert.equal(gateway.authorizeTadTracking(credential), true);
    assert.equal(calls.length, 0);
    assert.equal(values.get(firstKey), previous);
    assert.equal(writes.length, 0);
  } finally {
    gateway.stopTadTracking();
  }
});

function telemetryReadHarness(modes, initialRows = [], online = true) {
  const rows = new Map(initialRows.map(row => [row.ts, row]));
  const state = [];
  const notifications = [];
  const requests = [];
  let reads = 0;
  const openDB = async () => ({
    transaction(_name, mode) {
      const tx = {
        objectStore() {
          return {
            getAll() {
              const outcome = modes[reads++] || 'ok';
              const req = { result: [...rows.values()] };
              queueMicrotask(() => {
                if (outcome === 'request') { req.onerror?.(); return; }
                req.onsuccess?.();
                if (outcome === 'abort') { tx.onabort?.(); return; }
                tx.oncomplete?.();
              });
              return req;
            },
            get(key) {
              const req = { result: rows.get(key) };
              queueMicrotask(() => {
                req.onsuccess?.();
                queueMicrotask(() => tx.oncomplete?.());
              });
              return req;
            },
            delete(key) { rows.delete(key); },
          };
        },
      };
      if (mode === 'readonly' && modes[reads] === 'open') {
        reads++;
        throw new Error('fixture read failure');
      }
      return tx;
    },
  });
  const hook = loadTs('apps/driver/hooks/useBackgroundTelemetry.ts', {
    navigator: { onLine: online },
    localStorage: { getItem: key => ({
      tad_driver_user: JSON.stringify({ entityId: 'fixture-driver' }),
      TAD_DEVICE_ID: 'fixture-device',
    })[key] ?? null },
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return { status: 200, ok: true };
    },
    imports: {
      react: {
        useState(initial) {
          const index = state.length;
          state.push(initial);
          return [initial, value => { state[index] = value; }];
        },
        useRef: initial => ({ current: initial }),
        useCallback: callback => callback,
        useEffect() {},
      },
      '@tad/services': { supabase: {} },
      '../store/usePaymentStore': { usePaymentStore: () => ({ setLock() {} }) },
      '../utils/indexedDb': { openDB },
      '../lib/notificationEngine': { emitNotification: async (name, detail) => notifications.push({ name, detail }) },
      '../lib/gps-batch-receipt': { isCompleteGpsBatchReceipt: async () => true },
    },
  }).useBackgroundTelemetry();
  return { hook, state, rows, notifications, requests };
}

test('telemetry does not report unreadable IndexedDB as an empty synchronized queue', async () => {
  for (const mode of ['open', 'request', 'abort']) {
    const h = telemetryReadHarness([mode]);
    assert.deepEqual(await h.hook.syncPending(), { processed: 0, remaining: null, success: false });
    assert.equal(h.state[0], 'offline');
    assert.equal(h.requests.length, 0);
    assert.equal(h.notifications.length, 0);
    // A new read is allowed after a transient storage failure.
    assert.deepEqual(await h.hook.syncPending(), { processed: 0, remaining: 0, success: true });
  }
  const offline = telemetryReadHarness(['request'], [], false);
  assert.deepEqual(await offline.hook.syncPending(), { processed: 0, remaining: null, success: false });
  assert.equal(offline.requests.length, 0);
});

test('telemetry preserves committed ACK count when the next queue read fails', async () => {
  const row = { ts: 1, lat: 19.45, lng: -70.69, status: 'offline' };
  const h = telemetryReadHarness(['ok', 'abort'], [row]);
  assert.deepEqual(await h.hook.syncPending(), { processed: 1, remaining: null, success: false });
  assert.equal(h.requests.length, 1);
  assert.equal(h.rows.size, 0);
  assert.equal(h.notifications.length, 0);
  assert.equal(h.state[0], 'offline');
  assert.deepEqual(await h.hook.syncPending(), { processed: 0, remaining: 0, success: true });
  assert.equal(h.requests.length, 1);
});

function idbOpenHarness(load) {
  const requests = [];
  const indexedDB = {
    open(...args) {
      const request = { args, result: null, error: null, transaction: null };
      requests.push(request);
      return request;
    },
  };
  const api = load(indexedDB);
  function database(version, existing = false) {
    let hasStore = existing;
    const db = {
      version, closed: 0, created: 0,
      objectStoreNames: { contains: name => name === 'telemetry' && hasStore },
      createObjectStore(name, options) {
        if (name !== 'telemetry' || options.keyPath !== 'ts' || hasStore) throw new Error('unexpected schema write');
        hasStore = true;
        db.created++;
      },
      close() { db.closed++; },
    };
    return db;
  }
  return { requests, api, database };
}

async function checkIdbOpenCommit(load, assert) {
  const h = idbOpenHarness(load);
  let resolved = false;
  const first = h.api.openDB();
  const concurrent = h.api.openDB();
  const outcome = first.then(() => { resolved = true; }, () => {});
  const other = concurrent.then(() => {}, () => {});
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  const db = h.database(1);
  request.result = db;
  request.onupgradeneeded({ target: request });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(resolved, false);
  assert.equal(db.created, 1);
  request.error = new Error('fixture abort');
  request.onerror({ target: request });
  await assert.rejects(first, /fixture abort/);
  await assert.rejects(concurrent, /fixture abort/);
  await outcome;
  await other;
  assert.equal(resolved, false);

  const retry = h.api.openDB();
  assert.equal(h.requests.length, 2);
  const existing = h.database(3, true);
  h.requests[1].result = existing;
  h.requests[1].onsuccess({ target: h.requests[1] });
  assert.equal(await retry, existing);
  assert.equal(h.requests[1].args.length, 1);
  assert.equal(await h.api.openDB(), existing);
  assert.equal(existing.created, 0);
  existing.onversionchange();
  assert.equal(existing.closed, 1);
  const next = h.api.openDB();
  const replacement = h.database(4, true);
  h.requests[2].result = replacement;
  h.requests[2].onsuccess({ target: h.requests[2] });
  assert.equal(await next, replacement);
  existing.onclose();
  assert.equal(await h.api.openDB(), replacement);
  h.api.closeDB();
  assert.equal(replacement.closed, 1);
}

async function checkIdbExpand(load, assert) {
  const h = idbOpenHarness(load);
  const initial = h.api.openDB();
  const missing = h.database(2);
  h.requests[0].result = missing;
  h.requests[0].onsuccess({ target: h.requests[0] });
  await Promise.resolve();
  assert.equal(missing.closed, 1);
  assert.equal(h.requests[1].args[1], 3);
  const upgrade = h.requests[1];
  const db = h.database(3);
  upgrade.result = db;
  upgrade.onupgradeneeded({ target: upgrade });
  assert.equal(db.created, 1);
  upgrade.onsuccess({ target: upgrade });
  assert.equal(await initial, db);
  h.api.closeDB();

  const blocked = h.api.openDB();
  const request = h.requests[2];
  request.onblocked();
  await assert.rejects(blocked, /GPS_STORAGE_UPGRADE_BLOCKED/);
  let aborted = false;
  request.transaction = { abort() { aborted = true; } };
  request.result = h.database(4);
  request.onupgradeneeded({ target: request });
  assert.equal(aborted, true);
  assert.equal(request.result.created, 0);
  request.onsuccess({ target: request });
  assert.equal(request.result.closed, 1);
  const retry = h.api.openDB();
  h.requests[3].result = h.database(3, true);
  h.requests[3].onsuccess({ target: h.requests[3] });
  assert.equal(await retry, h.requests[3].result);
  h.api.closeDB();
}

test('telemetry database is published only after committed schema open', async () => {
  await checkIdbOpenCommit(indexedDB => loadTs('apps/driver/utils/indexedDb.ts', { indexedDB }), assert);
});

test('telemetry database supports additive schema recovery and blocked upgrades', async () => {
  await checkIdbExpand(indexedDB => loadTs('apps/driver/utils/indexedDb.ts', { indexedDB }), assert);
});

test('driver editorial chapter accent is decorative and progressive', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../apps/driver/components/landing/driver-landing.module.css'), 'utf8');
  const accent = css.match(/\.benefitCard::before \{[\s\S]*?\n\}/);
  assert.ok(accent);
  assert.match(accent[0], /pointer-events: none/);
  assert.match(accent[0], /content: ""/);
  const animation = css.match(/@keyframes tadBenefitAccent \{[\s\S]*?\n\}/);
  assert.ok(animation);
  assert.match(animation[0], /scaleX\(\.25\)/);
  assert.match(animation[0], /scaleX\(1\)/);
  assert.doesNotMatch(animation[0], /opacity|visibility|display/);
  assert.match(css, /@supports \(view-timeline-name: --tad-benefit-card\) and \(animation-timeline: --tad-benefit-card\) \{\s*@media \(prefers-reduced-motion: no-preference\)/);
});
