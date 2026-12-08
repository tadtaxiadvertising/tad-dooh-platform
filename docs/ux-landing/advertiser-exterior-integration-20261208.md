# ADV-V02-A — Exterior photograph integration

Date: 2026-12-08. Base `9733a457b86e7372194f5d429fa7e4be89b595df`. Cabin V3 #705 is merged and exact-head CI 48097067265 and main CI 48101255737 passed. Exterior approved as synthetic prototype direction in #702; no verified trip, actual location or fleet claim.

## Scope and decision

Introduce the existing local exterior photo to the first chapter of TaxiScrollStory only, both the animated desktop layer and static/reduced-motion cards. Keep existing CSS taxi and vector artwork underneath, and keep all three chapters, accessible summary, existing copy and links, tablet/report, QR, simulator, pricing, consent and signup unchanged. Same Framer Motion scroll value and opacity timing; reduce horizontal movement from 110px to 8px and scale from 1.14 to 1.045 to keep the full sedan in its frame. Use contained image rather than a cover crop, reserved static aspect ratio 16:9 or 4:3, lazy loading and explicit photo readiness. On load error or no JS, existing art remains; no JS may still fetch the hidden lazy image. The animated/static picture elements share local URLs; actual cache/transfer must be measured. Two exact public middleware paths, not a wildcard.

| Asset | Bytes | SHA-256 | Git blob |
|---|---:|---|---|
| desktop 1200×675 | 147992 | 6b0a5ef585f3b78b2ee1b3b111005b70d0544c13f487246d80f92697dbc6a17c | fec01ae34cea0a27cd0ef2cd4ca5a887cc49ceab |
| mobile 960×720 | 121832 | 9dca7bcfcef635fb4d6f81cc466421cfdf9dc376fbf401af22e9c18ecad8510e | 60cccfc665b6795ebcce26602d8d6979e762996d |

Both local files extracted from verified prototype, decoded, and hash-matched after transfer into GitHub. Private temporary Drive copies moved to Trash, no sharing changed. Both meet 150 KiB per-resource budget.

## Verification gate

Add source tests for budget, asset headers, fallback and exact paths; extend existing browser smoke with public 200/content type, decoded responsive source in reduced motion at 390/1440, animated exterior forward/reverse and no-JS art. Existing chapter/opacity, accessibility, finance and consent tests preserved. Full exact-head CI and manual screenshots remain mandatory, including load-error behavior and fit at 320/390/900/901/1440. No field performance or conversion claims. Check existing lab metrics and lazy-load transfers before integration. No merge/deploy; independent Supabase audit gap remains. Rollback as isolated PR revert. Subsequent work: align animated tablet with V3 and QR composition separately.
