#!/usr/bin/env node
'use strict';

// Advisory only. Never authorizes publication, skips CI, or deploys an image.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { TextDecoder } = require('node:util');

const SERVICES = ['driver', 'advertiser', 'admin', 'player', 'api'];
const PORTALS = ['driver', 'advertiser', 'admin'];
const ROOT_INPUTS = new Set([
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json',
  '.npmrc', '.dockerignore', 'Dockerfile',
]);

function validPath(value) {
  return typeof value === 'string' && value.length > 0
    && !/[\x00-\x1f\x7f\\]/.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..');
}

function classify(paths) {
  const affected = new Set();
  let unknownCount = 0;
  function all() {
    for (const service of SERVICES) affected.add(service);
  }
  if (!Array.isArray(paths)) throw new TypeError('Expected an array of changed paths.');
  for (const file of new Set(paths)) {
    if (!validPath(file)) {
      unknownCount++;
      all();
      continue;
    }
    if (file === 'README.md' || /^docs\/.+\.md$/i.test(file)) continue;
    if (ROOT_INPUTS.has(file) || file.startsWith('packages/')) {
      all();
      continue;
    }
    const docker = /^Dockerfile\.(driver|advertiser|admin|player|api)(?:\.dockerignore)?$/.exec(file);
    if (docker) {
      if (docker[1] === 'api') all();
      else affected.add(docker[1]);
      continue;
    }
    const app = /^apps\/(driver|advertiser|admin|player|api)\/(.+)$/.exec(file);
    if (app) {
      // Whole-workspace installs and broad COPY rules mean manifest/config
      // changes may affect other builds. API contracts are also shared.
      if (app[1] === 'api' || !/^(pages|src|components|public|styles)\//.test(app[2])
        || /(?:^|\/)(?:package\.json|.*lock\.yaml|.*\.config\.[^/]+|tsconfig[^/]*\.json)$/.test(app[2])) {
        all();
      } else {
        affected.add(app[1]);
      }
      continue;
    }
    unknownCount++;
    all();
  }
  return {
    status: unknownCount ? 'blocked-unclassified' : 'advisory',
    affectedServices: SERVICES.filter(service => affected.has(service)),
    portalCandidates: PORTALS.filter(service => affected.has(service)),
    unknownCount,
    publicationAuthorized: false,
    apiAndPlayerPublicationSupported: false,
  };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function changedPaths(base, head, cwd = path.resolve(__dirname, '..')) {
  for (const ref of [base, head]) {
    if (typeof ref !== 'string' || !/^[0-9a-f]{40}$/.test(ref)) {
      throw new Error('Use full lowercase 40-character commit SHAs.');
    }
    if (git(cwd, ['cat-file', '-t', ref]).toString('ascii').trim() !== 'commit') {
      throw new Error('Both SHAs must identify commit objects.');
    }
  }
  git(cwd, ['merge-base', '--is-ancestor', base, head]);
  // With rename detection off, both the old and new paths are present.
  const bytes = git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames',
    '--ignore-submodules=none', '--name-only', '-z', base, head, '--']);
  if (bytes.length === 0) return [];
  if (bytes[bytes.length - 1] !== 0) throw new Error('Incomplete Git diff.');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).slice(0, -1).split('\0');
}

if (require.main === module) {
  try {
    if (process.argv.length !== 4) throw new Error('Expected exactly two commit SHAs.');
    const result = classify(changedPaths(process.argv[2], process.argv[3]));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.status !== 'advisory') process.exitCode = 2;
  } catch {
    // Do not include raw Git errors, file names or environment in CI output.
    process.stderr.write('Impact unavailable: invalid SHAs, unavailable history, or incomplete diff. Publication not authorized.\n');
    process.exitCode = 2;
  }
}

module.exports = { classify, changedPaths };
