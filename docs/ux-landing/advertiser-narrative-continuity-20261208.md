# Advertiser narrative continuity — 2026-12-08

Base main `84fc9d743673f2ec297d504a6bd03f1a8033e639`. PR #711 merged after exact-head CI 48128002992 and Docker 48128003486 passed. Main CI 48129358009 and Docker 48129358068 passed. No overlapping open PR for this scope.

## Finding and decision

The DOM order in LandingPage.tsx is cinematic narrative → PassengerQrStory → optional CreativePreview → CampaignJourney → campaign simulator. Yet both rendered versions of TaxiScrollStory link "Prueba tu creatividad" to #creative-preview-title, skipping the QR section immediately after the story. This is a source-confirmed mismatch between editorial order and the forward CTA, not evidence of conversion loss. Make the next action "Ver la interacción QR" and point both existing links at #interaccion-qr. The QR section retains its direct simulator link, and the creative studio remains in the natural scroll sequence. The direct shortcut from the cinematic chapter to the creative studio is intentionally replaced; no new mandatory step, popup, event, tracking or forced scroll. Hero simulator links, pricing, consent, signup gating, local brand, uploaded-media preview, all original chapters, reporting, assets and motion remain unchanged.

## Verification

Two existing anchor substitutions and corresponding labels only in runtime. Update the previous source test that deliberately required the old link; preserve motion timing, educational and security tests. Add source order and direct simulator route assertions. Extend Chromium to activate the visible next link by keyboard on reduced-motion mobile/desktop, animated desktop and no-JS; assert correct hash, target below header, unchanged brand and budget, direct simulator link still present and no horizontal overflow. Full exact-head CI required. This is a navigation hypothesis, not a measured conversion uplift. No deployment, merge or infrastructure change. Rollback isolated PR. Follow up with section-length and commercial funnel evaluation using measured data; issue #707 and independent Supabase audit remain outstanding.
