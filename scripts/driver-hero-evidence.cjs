'use strict';

// Pure report projection: keep URLs only for matching, never in the report.
const DRIVER_HERO_WIDTHS = Object.freeze([581, 801, 1101, 1200, 1440]);

function summarizeDriverHero({ origin, currentSrc, renderedWidth, dpr, complete, naturalWidth, resources }) {
  function variant(raw) {
    try {
      const url = new URL(raw);
      if (url.origin !== origin || url.pathname !== '/_next/image') return null;
      const asset = new URL(url.searchParams.get('url'), origin);
      const width = url.searchParams.get('w');
      if (asset.origin !== origin || !/^\/_next\/static\/media\/tad-driver-taxi-headrest\.[\w-]+\.png$/.test(asset.pathname)
        || !/^[1-9]\d{0,4}$/.test(width || '')) return null;
      return { asset: asset.pathname, width: Number(width) };
    } catch { return null; }
  }
  const selected = variant(currentSrc);
  if (!selected || !complete || !(naturalWidth > 0) || !(renderedWidth > 0) || !(dpr > 0)) return null;
  const variants = resources.map(entry => ({ entry, variant: variant(entry.name) }))
    .filter(item => item.variant?.asset === selected.asset);
  const matches = variants.filter(item => item.entry.name === currentSrc);
  const entry = matches.length === 1 ? matches[0].entry : null;
  const timing = entry && [entry.startTime, entry.responseEnd, entry.transferSize, entry.encodedBodySize]
    .every(value => Number.isFinite(value) && value >= 0) && entry.responseEnd >= entry.startTime
    ? { startMs: entry.startTime, endMs: entry.responseEnd, transferredBytes: entry.transferSize,
      encodedBytes: entry.encodedBodySize } : null;
  return { renderedWidth, dpr, selectedWidth: selected.width, matchingResourceCount: matches.length,
    observedVariantWidths: [...new Set(variants.map(item => item.variant.width))].sort((a, b) => a - b), timing };
}

module.exports = { DRIVER_HERO_WIDTHS, summarizeDriverHero };
