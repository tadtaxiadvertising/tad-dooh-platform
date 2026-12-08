# QR visual continuity review — 2026-12-08

PR #709 passed CI and Docker, merged during this review as `f9d28b4f1055df2cd70b4be37e78735fb913f6e2`. Candidate report 16193949154 from run 48119671443 measured merge ref dc5a06be01f00d1ff82443ff6313c6a6200591de (parents dddf06eb1e1bf582998ef53a325417f474161783 and b4591cedf8b7b0e5e97fea1b28c04934601e4345; identical tree to current main). Baseline report 16195012362 from main run 48118634506. Both declare dirty working tree; compare observed lab builds only, not clean reproducible releases. Three fresh 390×844 Chromium contexts, reduced motion, 150ms latency, 204800 B/s down, 76800 B/s up, 4× CPU slowdown.

| Lab metric | Baseline | QR candidate | Delta |
|---|---:|---:|---:|
| Median LCP/FCP ms | 992 | 1024 | +32 |
| Median CLS | 0 | 0 | 0 |
| Initial JS gzip bytes | 178318 | 178651 | +333 |
| Initial CSS gzip bytes | 40876 | 41216 | +340 |
| Transferred bytes initial viewport | 287321 | 288005 | +684 |

Separate comparison of reports, not a controlled experiment or field data; full-page lazy image transfer and conversions unmeasured. Source artifact 16195741497 contains 42 screenshots. Inspected 390 and 1440 advertiser sections. Desktop confirms loaded composite; original QR headline uses #765c00 and simulator #494019 radial gradient, inconsistent with neutral/yellow TAD. Mobile full-page snapshot shows empty editorial plate, while actual scroll/decode browser assertions passed; possible lazy capture timing, not proof of visitor-visible failure. Follow-up: capture QR after scrolling and verify real failed-resource fallback at 320/390/960/961; do not mark as resolved without evidence.

Smallest change: neutral #171717 headline and eyebrow with #FFD400 underline accent; solid neutral simulator, neutral mobile destination, restaurant yellow and services gray. Preserve four other distinct sector palettes, all six sector states, copy, keyboard, CTA, media, middleware and commercial logic. Add source palette and real browser computed-color assertions, retaining contrast and sector tests. No dependencies or new assets; no deployment. New exact-head CI and screenshots required; issue #707 and separate Supabase assurance gap remain open.
