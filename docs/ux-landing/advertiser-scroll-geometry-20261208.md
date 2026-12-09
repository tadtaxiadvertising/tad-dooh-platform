# Advertiser scroll geometry baseline — 2026-12-08

Base main `b8478384be4a499ec751bbb4d26baa223ac4ae73`. PR #713 merged; exact-head CI 48150391431 and Docker 48150391659 passed, main CI 48153364359 and Docker 48153364212 passed. Artifact 16209554950 from successful PR run contains 48 screenshots including QR resilience, no-JS and CSS zoom. Reviewed advertiser reduced-motion full-page snapshots at all eight required widths. Image dimensions measured directly from PNGs (not estimated DOM coordinates).

| Width px | Viewport height px | Full screenshot height px | Viewport heights |
|---:|---:|---:|---:|
| 320 | 844 | 16598 | 19.67 |
| 360 | 844 | 15770 | 18.68 |
| 390 | 844 | 15807 | 18.73 |
| 430 | 844 | 15060 | 17.84 |
| 768 | 844 | 13507 | 16.00 |
| 1024 | 844 | 11043 | 13.08 |
| 1440 | 1000 | 11138 | 11.14 |
| 1920 | 1000 | 11213 | 11.21 |

These are full-page captures of a reduced-motion test context after interaction, not normal-motion desktop, first-visit field measurements or actual user scroll depth. Visual review of 390px shows QR begins around y=3900–4000 and simulator heading around y=10600–10700; budget output around y=12300–12450. Approximate visual coordinates only. Desktop reduced-motion screenshot is not a valid baseline for desktop scrub timing. Hero already has a direct simulator anchor; QR and studio also have direct links. Long editorial path is optional, not a required conversion path.

## Decision

Avoid shortening the experience by guesswork or removing the previously approved narrative. First establish exact DOM geometry under existing local-only CI contexts: all eight widths with reduced motion, eight without JS, and normal-motion 1440 desktop. Capture ten section rectangles and simulator start, first control, budget output and result CTA in document-relative CSS pixels at 100% zoom; include viewport, document height, mode, commit and dirty-tree flag. Add report to existing screenshot artifact and final CI JSON. No client instrumentation or analytics, no new requests, no personal data, no changes to runtime, layout, copy, routing, pricing or consent. No absolute scroll-length threshold until comparable data exists. Existing gates remain intact. Validate that landmarks are present, have nonzero height and preserve the simulator order.

Isolated Chromium fixture with the exact geometry reader passed 8 scenarios across 320/390/768/1440px and both motion preferences, including equal document-relative results before and after scroll. Fixture is representative markup, not full application runtime. Exact-head CI still required. Next: use actual geometry to compare mobile section heights and optional direct paths, then trial a bounded spacing or hierarchy improvement with before/after screenshots and unchanged accessibility/financial gates. Conversion improvement unmeasured. No merge/deployment. Issue #707 and independent Supabase assurance gap remain open.
