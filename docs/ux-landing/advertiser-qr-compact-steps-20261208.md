# Advertiser QR compact explanatory steps — 2026-12-08

Base main `59ab0874753bfea49997aaa2e1c37be8460319ab`. PR #714 exact-head CI 48154554276 passed. Geometry report in browser job 147790292880, artifact 16213021085, merge ref 66380341b0aa5d31467672448983932cba3d5b88 with identical tree 95fc5805199a7de643b8046ee285a401e9f9236f to main. Report marked dirty working tree; lab snapshots after test interactions, not real visitor behavior. Main CI 48181686744 and Docker 48181686888 both passed.

## Baseline and choice

| Mode / viewport | Document | QR height | Simulator start | First control | Budget | Result CTA |
|---|---:|---:|---:|---:|---:|---:|
| Reduced 390×844 | 15807 | 3272 | 10493 | 11601 | 12357 | 13013 |
| No JS 390×844 | 15862 | 3272 | 10623 | 11732 | 12488 | 13144 |
| Reduced 1440×1000 | 11138 | 1636 | 7333 | 7940 | 8564 | 9025 |
| Animated 1440×1000 | 11768 | 1636 | 7963 | 8570 | 9194 | 9655 |

At 390px the QR occupies 20.7% of total document height, the largest section. It includes three explanatory cards below the interactive sequence, which can share one surface without removing useful explanations. Keep all copy, numbering, contrasts, simulation, buttons, photo, fallback and anchors unchanged. Only CSS: group cards with separators and less padding at available section width <=924px; preserve wide desktop layout. Container queries respond to actual inline width, including CSS zoom. At <=240px stack the step number above the text and hide only the existing aria-hidden redundant check icon. No forced font reduction, overflow hiding or state changes.

## Isolated evidence

18/18 Chromium fixture cases (320,360,390,430,600,768,1020,1021,1440px × CSS zoom 100/200%). Exact explanatory text and relevant current CSS, Arial representative font, equivalent decorative icon. Verified text fit, three items, viewport bounds; normal desktop list geometry unchanged at 1021 and 1440. At 390px normal zoom list height 438.36→337.56px (-100.80px, -23.0%). Other normal mobile savings 80–100.8px. At 390px CSS zoom 200%, 1791.78→1332.84px; zoom geometry uses getBoundingClientRect painted pixels, not native zoom or actual application screenshots. An intermediate viewport-query-only variant clipped at 1021px CSS zoom 200%; replaced with available-width queries and verified all cases. No promise of identical full-page savings in Next runtime. Extend existing browser assertions for all three headings and substantive text, fit, font >=13px, visible content and compact order; exercise mobile, desktop, no-JS and zoom. Existing QR, motion, finance, accessibility and consent gates retained. New geometry report required to compare actual before/after; no conversion claim. No merge/deploy or production changes. Issue #707 and Supabase assurance gap remain open.
