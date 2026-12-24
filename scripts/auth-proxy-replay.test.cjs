const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../apps/advertiser/node_modules/typescript');

async function exercise(portal, method, route, outcomes, headers = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../apps', portal, 'pages/api/proxy/[...path].ts'), 'utf8');
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const attempts = [];
  const fixtureBody = Buffer.from('{"fixture":true}');
  const request = {
    method, query: { path: route.split('/') }, cookies: {},
    headers: { host: 'advertiser.fixture.invalid', ...headers },
  };
  const result = { status: null, body: null };
  const response = {
    setHeader() {},
    getHeaders() { return {}; },
    getHeader() { return undefined; },
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; },
    send(body) { result.body = body; return this; },
    end() { return this; },
  };
  const module = { exports: {} };
  const requireFixture = name => {
    assert.equal(name, 'next/dist/compiled/raw-body');
    return async () => fixtureBody;
  };
  const fetchFixture = async (url, options) => {
    attempts.push({ url, method: options.method, redirect: options.redirect, body: options.body, headers: options.headers });
    assert.ok(outcomes.length, 'Unexpected extra upstream request');
    const outcome = outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    return new Response(JSON.stringify(outcome.body), {
      status: outcome.status, headers: { 'content-type': 'application/json' },
    });
  };
  new Function('exports', 'module', 'require', 'process', 'fetch', 'console', javascript)(
    module.exports, module, requireFixture, { env: { INTERNAL_BACKEND_URL: 'http://api:3000' } },
    fetchFixture, { error() {}, warn() {}, log() {} },
  );
  await module.exports.default(request, response);
  return { attempts, ...result };
}

for (const portal of ['admin','advertiser','driver']) {
  test(portal + ' OAuth POST does not replay after ambiguous transport failure', async () => {
    const r = await exercise(portal,'POST','auth/oauth/exchange',[new Error('fetch failed')]);
    assert.equal(r.attempts.length,1);
    assert.equal(r.attempts[0].redirect,'error');
    assert.equal(r.status,503);
  });
  test(portal + ' successful OAuth POST goes upstream once', async () => {
    const r = await exercise(portal,'POST','auth/oauth/exchange',[{status:200,body:{ok:true}}]);
    assert.equal(r.attempts.length,1);
    assert.equal(r.attempts[0].redirect,'error');
    assert.equal(r.status,200);
  });
  test(portal + ' safe GET retains fallback', async () => {
    const r = await exercise(portal,'GET','fixture',[new Error('fetch failed'),{status:200,body:{ok:true}}]);
    assert.equal(r.attempts.length,2);
    assert.equal(r.attempts[0].redirect,'follow');
    assert.equal(r.status,200);
  });
}
