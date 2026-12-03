'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { inspectConfig } = require('./portal-config-preflight.cjs');

const now = 1796250000;
const project = 'ltdcdhqixvbpdcitthqf';
const publicFixture = ['sb', 'publishable', 'synthetic_fixture_not_a_real_key'].join('_');
const sha = value => createHash('sha256').update(value).digest('hex');
const base = {
  TAD_PORTAL: 'driver',
  NEXT_PUBLIC_SUPABASE_URL: 'https://' + project + '.supabase.co',
  NEXT_PUBLIC_API_URL: 'https://tad.api.ibusiness.com.do/api',
  BACKEND_INTERNAL_URL: 'http://tad-api:3000',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: publicFixture,
  TAD_EXPECTED_PUBLIC_KEY_SHA256: sha(publicFixture),
};
function check(overrides = {}) { return inspectConfig({ ...base, ...overrides }, now); }
function encode(x) { return Buffer.from(JSON.stringify(x)).toString('base64url'); }
function legacy(overrides = {}, header = { alg: 'HS256', typ: 'JWT' }) {
  return [encode(header), encode({ iss: 'supabase', role: 'anon', ref: project, iat: now - 10, exp: now + 60, ...overrides }), Buffer.alloc(32).toString('base64url')].join('.');
}
function withKey(key) { return { NEXT_PUBLIC_SUPABASE_ANON_KEY: key, TAD_EXPECTED_PUBLIC_KEY_SHA256: sha(key) }; }

test('all three portals pass offline only with independently matched public key', () => {
  for (const TAD_PORTAL of ['driver', 'advertiser', 'admin']) {
    const result = check({ TAD_PORTAL });
    assert.equal(result.status, 'offline-preflight-passed');
    assert.equal(result.keyKind, 'publishable');
    for (const name of ['signatureVerified', 'liveProjectIdentityVerified', 'productionEquivalenceVerified', 'publicationAuthorized']) assert.equal(result[name], false);
  }
  assert.equal(check({ TAD_PORTAL: 'api' }).status, 'blocked');
});

test('rejects alternate projects, URL tricks, staging, and unexpected backend targets', () => {
  for (const [name, value] of [
    ['NEXT_PUBLIC_SUPABASE_URL', 'https://other.supabase.co'],
    ['NEXT_PUBLIC_SUPABASE_URL', base.NEXT_PUBLIC_SUPABASE_URL + '.invalid'],
    ['NEXT_PUBLIC_SUPABASE_URL', base.NEXT_PUBLIC_SUPABASE_URL + '/'],
    ['NEXT_PUBLIC_API_URL', 'https://tad.api.ibusiness.com.do@evil.invalid/api'],
    ['NEXT_PUBLIC_API_URL', 'http://tad.api.ibusiness.com.do/api'],
    ['NEXT_PUBLIC_API_URL', base.NEXT_PUBLIC_API_URL + '?x=1'],
    ['BACKEND_INTERNAL_URL', 'http://127.0.0.1:5999'],
    ['BACKEND_INTERNAL_URL', 'http://tad-api:3000/api'],
    ['INTERNAL_BACKEND_URL', 'https://evil.invalid'],
    ['BACKEND_URL', 'http://other:3000'],
  ]) assert.equal(check({ [name]: value }).status, 'blocked', name);
  assert.equal(check({ INTERNAL_BACKEND_URL: base.BACKEND_INTERNAL_URL }).status, 'offline-preflight-passed');
});

test('rejects privileged keys, placeholders, user JWTs, bad project, expiry and malformed signatures', () => {
  for (const key of [
    ['sb', 'secret', 'synthetic_fixture_not_a_real_key'].join('_'),
    'REPLACE_WITH_REAL_ANON_KEY', 'fixture-anon-key', '', publicFixture + '\n',
    legacy({ role: 'service_role' }), legacy({ role: 'authenticated' }),
    legacy({ ref: 'other' }), legacy({ exp: now }), legacy({ iat: now + 1 }),
    legacy({}, { alg: 'none', typ: 'JWT' }), legacy().replace(/\.[^.]+$/, '.x'),
  ]) assert.equal(check(withKey(key)).status, 'blocked');
  assert.equal(check(withKey(legacy())).keyKind, 'legacy-anon');
  assert.equal(check(withKey(legacy())).status, 'offline-preflight-passed');
});

test('requires independent fingerprint even for syntactically public keys', () => {
  for (const expected of ['', 'bad', '0'.repeat(64), undefined]) {
    assert.equal(check({ TAD_EXPECTED_PUBLIC_KEY_SHA256: expected }).status, 'blocked');
  }
  assert.equal(check({ NEXT_PUBLIC_SUPABASE_ANON_KEY: publicFixture + 'x' }).status, 'blocked');
});

test('CLI refuses arguments and never prints values or fingerprints on either path', () => {
  const script = path.join(__dirname, 'portal-config-preflight.cjs');
  for (const [env, args, status] of [[base, [], 0], [{ ...base, TAD_EXPECTED_PUBLIC_KEY_SHA256: '0'.repeat(64) }, [], 2], [base, [publicFixture], 2]]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
    assert.equal(result.status, status, result.stderr);
    const output = result.stdout + result.stderr;
    for (const value of [publicFixture, sha(publicFixture), '0'.repeat(64), base.NEXT_PUBLIC_SUPABASE_URL, base.BACKEND_INTERNAL_URL]) assert.ok(!output.includes(value));
  }
});
