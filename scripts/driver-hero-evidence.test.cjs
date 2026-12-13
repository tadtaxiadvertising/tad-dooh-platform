'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DRIVER_HERO_WIDTHS, summarizeDriverHero } = require('./driver-hero-evidence.cjs');
const origin = 'http://127.0.0.1:3004';
const src = width => origin + '/_next/image?url=%2F_next%2Fstatic%2Fmedia%2Ftad-driver-taxi-headrest.abc123.png&w=' + width + '&q=75';
const entry = (name, overrides = {}) => ({ name, startTime: 100, responseEnd: 300,
  transferSize: 20300, encodedBodySize: 20000, ...overrides });
const sample = overrides => summarizeDriverHero({ origin, currentSrc: src(1080), renderedWidth: 517,
  dpr: 2, complete: true, naturalWidth: 540, resources: [entry(src(1080))], ...overrides });

test('responsive widths and exact selected resource evidence', () => {
  assert.deepEqual(DRIVER_HERO_WIDTHS, [581, 801, 1101, 1200, 1440]);
  assert.deepEqual(sample({ resources: [entry(src(1080)), entry(src(1200)),
    entry(src(750).replace('tad-driver-taxi-headrest', 'other'))] }), {
    renderedWidth: 517, dpr: 2, selectedWidth: 1080, matchingResourceCount: 1,
    observedVariantWidths: [1080, 1200], timing: { startMs: 100, endMs: 300,
      transferredBytes: 20300, encodedBytes: 20000 } });
});
test('missing or ambiguous resource timing is null, not zero', () => {
  assert.equal(sample({ resources: [] }).timing, null);
  const duplicate = sample({ resources: [entry(src(1080)), entry(src(1080))] });
  assert.equal(duplicate.matchingResourceCount, 2);
  assert.equal(duplicate.timing, null);
  assert.equal(sample({ resources: [entry(src(1080), { transferSize: NaN })] }).timing, null);
  assert.equal(sample({ resources: [entry(src(1080), { responseEnd: 50 })] }).timing, null);
  assert.equal(sample({ resources: [entry(src(1080), { transferSize: 0 })] }).timing.transferredBytes, 0);
});
test('reject wrong image, remote origin, malformed width and incomplete decode; report no URLs', () => {
  for (const currentSrc of [src(1080).replace(origin, 'https://remote.invalid'),
    src(1080).replace('tad-driver-taxi-headrest', 'other'), src('x'), 'not-a-url',
    src(1080).replace('%2F_next', 'https%3A%2F%2Fremote.invalid%2F_next')]) {
    assert.equal(sample({ currentSrc }), null);
  }
  assert.equal(sample({ complete: false }), null);
  assert.equal(sample({ naturalWidth: 0 }), null);
  const currentSrc = src(1080) + '&private=fixture';
  assert.doesNotMatch(JSON.stringify(sample({ currentSrc, resources: [entry(currentSrc)] })), /private|fixture|http|_next/);
});
