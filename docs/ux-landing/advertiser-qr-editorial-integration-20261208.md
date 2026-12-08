# ADV-V02-B — Passenger QR photographic editorial integration

2026-12-08. Base `dddf06eb1e1bf582998ef53a325417f474161783`. PR #708 merged after all exact-head CI gates passed, including Chromium (48112391731 attempt 2). Post-merge main CI 48118634506 still running at preparation. Issue #707 native crash remains open despite recovered financial gate; no financial changes.

## Objective and decisions

Show the passenger's optional interaction with a promotion without implying a real scan or a guaranteed sale. Reuse the approved V3 cabin and original SVG's accessible description. The new photo is a decorative editorial composite, not a replacement for the six-sector simulation or a physical installation reference. Keep existing selected/scanned state and keyboard actions. Editorial brand and action derive from the existing local sanitized brand/sector; scan-line glyphs are not QR codes. No automatic scan, permissions, external link, API request, tracking or new data. Static yellow TAD creative remains separate from existing sector palettes. Photo visible only when both decoded cabin rendition and hand match readiness; fallback SVG stays underneath with its original alt. Reserve 3:2 desktop and 1:1 mobile plate, same 960px cut and exact V3 screen coordinates. Keep entire active screen and phone interface aligned independently. Hand extends below/right of frame intentionally; synthetic wardrobe differs from original passenger. No claim of a real trip or verified hardware.

## Media

Only new resource: tad-phone-hand-v1.webp, 440×570 RGBA, 28818 bytes (28.1 KiB), SHA-256 9ca7abe14a546b44eec7b910a1fa282e3f7f1fce0f13dcee7681e49bb4889954, Git blob 7d30b97c1bf970872192e982570cdd843b53faaa. Extracted from verified prototype ZIP, alpha decoded, hash matched after private temporary Drive transfer, temporary copy trashed. No permission changes. Both V3 WebP unchanged, lazy loading, one exact middleware path. Existing SVG still downloads; real total transfer and LCP require measurement. No new library.

## Validation and rollback

Chromium local CSS fixture with actual three WebP, representative existing editorial layout and candidate CSS: 72/72 geometry cases, 12 widths (320,390,600,601,768,960,961,1020,1021,1280,1440,1920), six brand/action combinations including 24 W, 24/24 hidden states for missing hand or mismatched rendition. Rectangles, text fit, aspect, responsive source and horizontal overflow checked. Reviewed 1440 screenshot. This is not full Next/React hydration or actual network error verification. New source and browser regressions cover local assets, public 200, live brand/action, responsive overlay, long names, no-JS fallback; existing six-sector behavior preserved. Full exact-head CI, real load failure, visual comparison and performance gates pending. No merge/deploy. Revert isolated PR if needed. Independent Supabase audit gap remains.
