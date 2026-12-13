'use strict';
const assert = require('node:assert/strict');

const LEGACY_SIZES = '(max-width: 580px) calc(100vw - 36px), (max-width: 800px) 600px, (max-width: 1100px) 45vw, 600px';

function imageVariant(raw, origin) {
  const url = new URL(raw, origin);
  const asset = url.searchParams.get('url');
  const quality = Number(url.searchParams.get('q'));
  assert.ok(url.origin === origin && url.pathname === '/_next/image' && !url.username && !url.password &&
    /^\/_next\/static\/media\/tad-driver-taxi-headrest\.[\w-]+\.png$/.test(asset || '') &&
    /^[1-9]\d{0,4}$/.test(url.searchParams.get('w') || '') && Number.isInteger(quality) && quality >= 1 && quality <= 100,
  'Fixture requires a local approved Next image variant.');
  return { asset, quality };
}

function createHeroProfiles(origin, emitted, getImageProps) {
  const { asset, quality } = imageVariant(emitted.src, origin);
  const generate = sizes => getImageProps({ src: asset, alt: '', width: 1536, height: 1024,
    priority: true, quality, sizes }).props;
  const current = generate(emitted.sizes);
  assert.equal(current.src, emitted.src, 'Next fixture source must match emitted source.');
  assert.equal(current.srcSet, emitted.srcSet, 'Next fixture candidates must match emitted candidates.');
  return { current, legacy: generate(LEGACY_SIZES) };
}

function heroFixture(origin, profile, renderedWidth) {
  const expected = imageVariant(profile.src, origin);
  assert.ok(Number.isFinite(renderedWidth) && renderedWidth > 0, 'Fixture width must be positive.');
  assert.ok(typeof profile.sizes === 'string' && profile.sizes.length > 0);
  const candidates = profile.srcSet.split(',');
  assert.ok(candidates.length > 1);
  for (const candidate of candidates) {
    const match = candidate.trim().match(/^(\S+) ([1-9]\d{0,4})w$/);
    assert.ok(match, 'Fixture requires width descriptors.');
    assert.deepEqual(imageVariant(match[1], origin), expected);
    assert.equal(new URL(match[1], origin).searchParams.get('w'), match[2]);
  }
  const attr = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,">' +
    `<link rel="preload" as="image" imagesrcset="+"attr(profile.srcSet)"+String.raw" imagesizes="+"attr(profile.sizes)"+String.raw">` +
    `</head><body><img alt="" width="1536" height="1024" style="width:+"renderedWidth"+String.rawpx;height:auto" ` +
    `sizes="+"attr(profile.sizes)"+String.raw" srcset="+"attr(profile.srcSet)"+String.raw" src="+"attr(profile.src)"+String.raw"></body></html>`;
}

function compareHeroPair(live, legacy, current) {
  const single = sample => sample?.matchingResourceCount === 1 && sample.observedVariantWidths?.length === 1 &&
    sample.observedVariantWidths[0] === sample.selectedWidth && sample.timing?.transferredBytes > 0 && sample.timing?.encodedBytes > 0;
  if (![live, legacy, current].every(single) || live.selectedWidth !== current.selectedWidth ||
    live.timing.encodedBytes !== current.timing.encodedBytes) {
    return { status: 'NOT COMPARABLE', savedTransferBytes: null, savedEncodedBytes: null };
  }
  return { status: 'COMPARABLE', savedTransferBytes: legacy.timing.transferredBytes - current.timing.transferredBytes,
    savedEncodedBytes: legacy.timing.encodedBytes - current.timing.encodedBytes };
}

module.exports = { LEGACY_SIZES, createHeroProfiles, heroFixture, compareHeroPair };
