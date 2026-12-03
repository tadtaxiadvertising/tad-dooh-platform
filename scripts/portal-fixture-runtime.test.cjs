'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/validate-portal-fixture.sh');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/validate-portal-fixture.yml'), 'utf8');
const valid = { PORTAL: 'driver', SOURCE_SHA: 'a'.repeat(40), DIGEST: 'sha256:' + 'b'.repeat(64) };

function run(mode, env) {
  return spawnSync('bash', [script, mode], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', ...valid, ...env } });
}

test('manual validation has only read permissions and no production deployment', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /packages: read/);
  assert.doesNotMatch(workflow, /packages: write|push: true|easypanel\/deploy|railway\/deploy/);
  assert.ok(workflow.indexOf('--check-input') < workflow.indexOf('docker/login-action'));
  assert.match(workflow, /persist-credentials: false/);
});

test('inputs reject tags, shell metacharacters, and unsupported portals before registry access', () => {
  assert.equal(run('--check-input', {}).status, 0);
  for (const env of [{ PORTAL: 'api' }, { PORTAL: 'driver;exit 0' },
    { SOURCE_SHA: 'main' }, { DIGEST: 'latest' }, { DIGEST: 'sha256:bad' }]) {
    assert.equal(run('--check-input', env).status, 2);
    assert.equal(run('--validate', env).status, 2);
  }
});

function fixture(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tad-fixture-runtime-'));
  try {
    const calls = path.join(dir, 'calls');
    fs.writeFileSync(path.join(dir, 'docker'), [
      '#!/usr/bin/env bash',
      'printf "%s\\n" "$*" >> "$CALLS"',
      'case "$1:$2" in',
      '  pull:*) exit 0 ;;',
      '  image:inspect)',
      '    case "$*" in',
      '      *org.opencontainers.image.revision*) echo "$SOURCE_SHA" ;;',
      '      *com.tad.release-purpose*) echo "$FIXTURE_LABEL" ;;',
      '      *Config.User*) echo nextjs ;;',
      '      *) exit 3 ;;',
      '    esac ;;',
      '  run:*) echo fixture-container ;;',
      '  inspect:*) case "$*" in *State.Health*) echo healthy ;; *) echo running ;; esac ;;',
      '  exec:*) case "$*" in *curl*) echo "$HTTP_STATUS" ;; *) exit 0 ;; esac ;;',
      '  rm:*) exit 0 ;;',
      '  *) exit 3 ;;',
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    fn({ PATH: dir + path.delimiter + process.env.PATH, CALLS: calls,
      FIXTURE_LABEL: 'synthetic-fixture-not-for-production', HTTP_STATUS: '200' },
      () => fs.readFileSync(calls, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('valid fixture is pulled by digest, run without network, checked and removed', () => {
  fixture((env, calls) => {
    const result = run('--validate', env);
    assert.equal(result.status, 0, result.stderr);
    const log = calls();
    assert.ok(log.includes('pull ghcr.io/tadtaxiadvertising/tad-dooh-platform-driver-fixture@' + valid.DIGEST));
    assert.match(log, /run -d --pull never --network none --cap-drop ALL/);
    assert.match(log, /driver\/login/);
    assert.match(log, /aviso-legal/);
    assert.match(log, /rm -f fixture-container/);
    assert.doesNotMatch(log, /--publish|--privileged|--volume|--env-file/);
  });
});

test('wrong label blocks startup and failed HTTP validation still cleans up', () => {
  fixture((env, calls) => {
    assert.equal(run('--validate', { ...env, FIXTURE_LABEL: 'production' }).status, 2);
    assert.doesNotMatch(calls(), /run -d/);
  });
  fixture((env, calls) => {
    assert.equal(run('--validate', { ...env, HTTP_STATUS: '503' }).status, 2);
    assert.match(calls(), /rm -f fixture-container/);
  });
});
