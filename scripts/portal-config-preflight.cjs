#!/usr/bin/env node
'use strict';

// Offline advisory check only. Never logs values, contacts a service, or authorizes a build.
const { createHash, timingSafeEqual } = require('node:crypto');

const PROJECT = 'ltdcdhqixvbpdcitthqf';
const TARGET = Object.freeze({
  NEXT_PUBLIC_SUPABASE_URL: 'https://' + PROJECT + '.supabase.co',
  NEXT_PUBLIC_API_URL: 'https://tad.api.ibusiness.com.do/api',
  BACKEND_INTERNAL_URL: 'http://tad-api:3000',
});

function decodeObject(segment) {
  const bytes = Buffer.from(segment, 'base64url');
  if (bytes.toString('base64url') !== segment) throw Error('noncanonical encoding');
  const value = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid object');
  return value;
}

function keyKind(key, nowSeconds) {
  if (typeof key !== 'string' || key.length > 4096 || key.trim() !== key) return null;
  if (/^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(key)) return 'publishable';
  // Legacy keys are JWTs. Decoding is not signature verification.
  const parts = key.split('.');
  if (parts.length !== 3 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const header = decodeObject(parts[0]);
    const payload = decodeObject(parts[1]);
    const signature = Buffer.from(parts[2], 'base64url');
    if (header.alg !== 'HS256' || header.typ !== 'JWT'
      || signature.length !== 32 || signature.toString('base64url') !== parts[2]
      || payload.iss !== 'supabase' || payload.role !== 'anon'
      || payload.ref !== PROJECT || !Number.isSafeInteger(payload.iat)
      || !Number.isSafeInteger(payload.exp) || payload.iat > nowSeconds
      || payload.exp <= nowSeconds || payload.exp <= payload.iat) return null;
    return 'legacy-anon';
  } catch {
    return null;
  }
}

function inspectConfig(env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const errors = [];
  if (!['driver', 'advertiser', 'admin'].includes(env.TAD_PORTAL)) errors.push('UNSUPPORTED_PORTAL');
  for (const [name, value] of Object.entries(TARGET)) {
    if (env[name] !== value) errors.push('TARGET_MISMATCH_' + name);
  }
  // All three proxies give these aliases precedence over the public fallback.
  for (const name of ['INTERNAL_BACKEND_URL', 'BACKEND_URL']) {
    if (env[name] !== undefined && env[name] !== '' && env[name] !== TARGET.BACKEND_INTERNAL_URL) {
      errors.push('BACKEND_ALIAS_MISMATCH_' + name);
    }
  }
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const kind = keyKind(key, nowSeconds);
  if (!kind) errors.push('PUBLIC_KEY_TYPE_OR_CLAIMS_INVALID');
  const expected = env.TAD_EXPECTED_PUBLIC_KEY_SHA256;
  if (typeof expected !== 'string' || expected.length !== 64 || !/^[0-9a-f]{64}$/.test(expected)) {
    errors.push('INDEPENDENT_KEY_FINGERPRINT_REQUIRED');
  } else if (kind) {
    const actual = createHash('sha256').update(key, 'utf8').digest();
    if (!timingSafeEqual(actual, Buffer.from(expected, 'hex'))) errors.push('PUBLIC_KEY_FINGERPRINT_MISMATCH');
  }

  return {
    status: errors.length ? 'blocked' : 'offline-preflight-passed',
    errors,
    keyKind: kind,
    signatureVerified: false,
    liveProjectIdentityVerified: false,
    productionEquivalenceVerified: false,
    publicationAuthorized: false,
  };
}

if (require.main === module) {
  if (process.argv.length !== 2) {
    process.stderr.write('Use environment variables only; no arguments accepted.\n');
    process.exitCode = 2;
  } else {
    const result = inspectConfig(process.env);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.status !== 'offline-preflight-passed') process.exitCode = 2;
  }
}

module.exports = { inspectConfig };
