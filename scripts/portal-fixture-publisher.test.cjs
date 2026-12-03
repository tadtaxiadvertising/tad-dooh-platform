'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-portal-fixture.yml'), 'utf8');

test('portal fixture publisher is manually triggered and limited to main and three portals', () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^on:\n\s+(push|pull_request|schedule):/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /github\.repository == 'tadtaxiadvertising\/tad-dooh-platform'/);
  assert.match(workflow, /driver\|advertiser\|admin\) ;;/);
  assert.match(workflow, /Unsupported portal/);
  assert.match(workflow, /file: \.\/Dockerfile\.\$\{\{ steps\.portal\.outputs\.name \}\}/);
});

test('publisher requires real same-SHA green CI before registry access', () => {
  const index = workflow.indexOf('Require same-SHA executed green CI and Docker checks');
  assert.ok(index > 0 && index < workflow.indexOf('docker/login-action@v3'));
  assert.match(workflow, /current\.data\.commit\.sha !== sha/);
  assert.match(workflow, /current\.data\.protected !== true/);
  assert.match(workflow, /enforcedChecks\?\.enforcement_level !== 'everyone'/);
  assert.match(workflow, /check\.app_id === 15368/);
  assert.match(workflow, /run\.path === trustedPaths\[name\]/);
  assert.match(workflow, /run\.head_sha === sha/);
  assert.match(workflow, /latest\.conclusion !== 'success'/);
  assert.match(workflow, /job\.runner_id <= 0/);
  assert.match(workflow, /job\.steps\.length === 0/);
  assert.match(workflow, /step\.conclusion !== 'success'/);
  assert.match(workflow, /Advisory deployment impact regression/);
  assert.match(workflow, /Smoke both production builds with local-only Chromium/);
});

test('all build arguments are fixed synthetic values, never real secrets', () => {
  const start = workflow.indexOf('          build-args: |\n');
  const end = workflow.indexOf('          provenance:', start);
  assert.ok(start >= 0 && end > start);
  assert.deepEqual(workflow.slice(start, end).trim().split('\n').slice(1).map(line => line.trim()), [
    'NEXT_PUBLIC_SUPABASE_URL=https://fixture.supabase.invalid',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-anon-key',
    'NEXT_PUBLIC_API_URL=http://127.0.0.1:5999',
    'BACKEND_INTERNAL_URL=http://127.0.0.1:5999',
  ]);
  assert.deepEqual([...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map(match => match[1]), ['GITHUB_TOKEN', 'GITHUB_TOKEN']);
  assert.doesNotMatch(workflow, /secret-envs:|secret-files:|DATABASE_URL|SERVICE_ROLE_KEY|JWT_SECRET/);
  assert.match(workflow, /persist-credentials: false/);
});

test('fixture images have separate package names, explicit labels and immutable digest evidence', () => {
  assert.match(workflow, /-fixture:sha-/);
  assert.match(workflow, /-fixture@%s/);
  assert.match(workflow, /com\.tad\.release-purpose=synthetic-fixture-not-for-production/);
  assert.match(workflow, /sha256:\[0-9a-f\]\{64\}/);
  assert.match(workflow, /Never promote this fixture to production/);
  assert.match(workflow, /sbom: true/);
  assert.doesNotMatch(workflow, /railway\/deploy|easypanel\/deploy|docker stack deploy|kubectl apply|Dockerfile\.api|Dockerfile\.player/);
});
