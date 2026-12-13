'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LEGACY_SIZES, createHeroProfiles, heroFixture, compareHeroPair } = require('./driver-hero-counterfactual.cjs');
const origin = 'http://127.0.0.1:3004';
const src = width => '/_next/image?url=%2F_next%2Fstatic%2Fmedia%2Ftad-driver-taxi-headrest.abc123.png&w=' + width + '&q=75';
const profile = { src: src(1200), srcSet: `${src(750)} 750w, ${src(1200)} 1200w`, sizes: '530px' };

test('generate legacy and current candidates with injected Next interface; reject emitted mismatch', () => {
  const getImageProps = props => {
    assert.equal(props.src, '/_next/static/media/tad-driver-taxi-headrest.abc123.png');
    assert.equal(props.quality, 75);
    return { props: { ...profile, sizes: props.sizes } };
  };
  assert.equal(createHeroProfiles(origin, profile, getImageProps).legacy.sizes, LEGACY_SIZES);
  assert.throws(() => createHeroProfiles(origin, { ...profile, srcSet: 'wrong' }, getImageProps), /match emitted candidates/);
});
test('fixture preserves preload/image candidates, escapes attributes and rejects external or inconsistent variants', () => {
  const html = heroFixture(origin, profile, 517);
  assert.match(html, /imagesrcset=.*&amp;w=750/);
  assert.match(html, /sizes="530px"/);
  assert.match(heroFixture(origin, { ...profile, sizes: '"<x>' }, 517), /&quot;&lt;x&gt;/);
  for (const srcSet of [profile.srcSet.replace('/_next/image', 'https://remote.invalid/_next/image'),
    profile.srcSet.replace('750w', '800w'), profile.srcSet.replace('q=75', 'q=90')]) {
    assert.throws(() => heroFixture(origin, { ...profile, srcSet }, 517));
  }
});
test('compare only single unambiguous transfers matching live current variant and encoded bytes', () => {
  const sample = (width, bytes) => ({ selectedWidth: width, matchingResourceCount: 1,
    observedVariantWidths: [width], timing: { transferredBytes: bytes + 300, encodedBytes: bytes } });
  const live = sample(1080, 78620), legacy = sample(1200, 90000), current = sample(1080, 78620);
  assert.deepEqual(compareHeroPair(live, legacy, current), { status: 'COMPARABLE', savedTransferBytes: 11380, savedEncodedBytes: 11380 });
  for (const altered of [{ ...current, timing: null }, { ...current, observedVariantWidths: [750, 1080] },
    sample(750, 78620), sample(1080, 80000)]) {
    assert.deepEqual(compareHeroPair(live, legacy, altered), { status: 'NOT COMPARABLE', savedTransferBytes: null, savedEncodedBytes: null });
  }
  assert.equal(compareHeroPair(current, current, current).savedEncodedBytes, 0);
});
