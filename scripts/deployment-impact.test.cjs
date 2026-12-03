'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { classify, changedPaths } = require('./deployment-impact.cjs');

const all = ['driver', 'advertiser', 'admin', 'player', 'api'];
const portals = ['driver', 'advertiser', 'admin'];

test('portal-local changes produce advisory candidates, never authorization', () => {
  for (const role of portals) {
    const result = classify(['apps/' + role + '/pages/login.tsx']);
    assert.deepEqual(result.affectedServices, [role]);
    assert.deepEqual(result.portalCandidates, [role]);
    assert.equal(result.status, 'advisory');
    assert.equal(result.publicationAuthorized, false);
  }
  assert.deepEqual(classify(['apps/driver/pages/aviso-legal.tsx']).portalCandidates, ['driver']);
});

test('shared packages, root inputs, app manifests and API conservatively affect all', () => {
  for (const file of ['packages/ui/index.ts', 'pnpm-lock.yaml', 'package.json',
    '.dockerignore', 'apps/admin/package.json', 'apps/driver/next.config.js',
    'apps/api/src/app.ts']) {
    const result = classify([file]);
    assert.deepEqual(result.affectedServices, all, file);
    assert.deepEqual(result.portalCandidates, portals, file);
    assert.equal(result.publicationAuthorized, false);
    assert.equal(result.apiAndPlayerPublicationSupported, false);
  }
});

test('player and Dockerfile changes stay advisory', () => {
  assert.deepEqual(classify(['apps/player/src/App.tsx']).portalCandidates, []);
  assert.deepEqual(classify(['apps/player/src/App.tsx']).affectedServices, ['player']);
  assert.deepEqual(classify(['Dockerfile.advertiser.dockerignore']).portalCandidates, ['advertiser']);
  assert.deepEqual(classify(['Dockerfile.api']).affectedServices, all);
});

test('empty or markdown-only changes have no candidates', () => {
  for (const files of [[], ['README.md', 'docs/guide.md']]) {
    assert.deepEqual(classify(files).affectedServices, []);
    assert.equal(classify(files).publicationAuthorized, false);
  }
});

test('unknown, malformed and unclassified inputs fail closed', () => {
  for (const file of ['npmfix2/package.json', '.github/workflows/new.yml', 'scripts/build.cjs',
    'apps/new-app/index.ts', 'docs/tool.js', '../apps/driver/pages/login.tsx',
    '/apps/driver/pages/login.tsx', 'apps\\driver\\pages\\login.tsx',
    'apps/driver/pages/x\n.tsx', '']) {
    const result = classify(['apps/driver/pages/login.tsx', file]);
    assert.equal(result.status, 'blocked-unclassified', file);
    assert.deepEqual(result.affectedServices, all);
    assert.equal(result.publicationAuthorized, false);
  }
  assert.throws(() => classify(null));
});

test('multiple paths are deduplicated and ordered', () => {
  assert.deepEqual(classify(['apps/admin/pages/login.tsx', 'apps/driver/pages/a.tsx',
    'apps/admin/pages/login.tsx']).portalCandidates, ['driver', 'admin']);
});

test('Git diff includes deletions and both sides of cross-portal renames', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tad-impact-'));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'Fixture');
    git('config', 'commit.gpgsign', 'false');
    for (const role of ['driver', 'admin']) fs.mkdirSync(path.join(cwd, 'apps', role, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'apps/driver/pages/old file.tsx'), 'fixture');
    fs.writeFileSync(path.join(cwd, 'apps/admin/pages/deleted.tsx'), 'delete me');
    git('add', '.');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    fs.renameSync(path.join(cwd, 'apps/driver/pages/old file.tsx'), path.join(cwd, 'apps/admin/pages/new file.tsx'));
    fs.unlinkSync(path.join(cwd, 'apps/admin/pages/deleted.tsx'));
    git('add', '-A');
    git('commit', '-qm', 'head');
    const head = git('rev-parse', 'HEAD');
    const files = changedPaths(base, head, cwd);
    assert.deepEqual([...files].sort(), ['apps/admin/pages/deleted.tsx', 'apps/admin/pages/new file.tsx', 'apps/driver/pages/old file.tsx']);
    assert.deepEqual(classify(files).portalCandidates, ['driver', 'admin']);
    assert.deepEqual(changedPaths(head, head, cwd), []);
    assert.throws(() => changedPaths(head, base, cwd));
    assert.throws(() => changedPaths('main', head, cwd));
    assert.throws(() => changedPaths('0'.repeat(40), head, cwd));
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('CLI rejects non-SHA input without leaking raw input', () => {
  const marker = 'invalid-ref-fixture';
  const result = spawnSync(process.execPath, [path.join(__dirname, 'deployment-impact.cjs'), marker, 'main'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Publication not authorized/);
  assert.ok(!result.stderr.includes(marker));
});
