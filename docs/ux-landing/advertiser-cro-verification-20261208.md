# Advertiser CRO verification checkpoint — 2026-12-08 (AST)

## Scope and decision

PRs #714–#722 established scroll geometry, compacted the QR story and simulator, and diagnosed then fixed commercial disclosure reflow. Main observed at `0ea54c8d82affc1c188feddca9688ff6d3945b9b` (#722 merged). PR #722 exact-head [CI Quality Gates](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48209088481) and [Docker Image CI](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48209088473) succeeded. Main post-merge runs [48211022602](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48211022602) and [48211022524](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48211022524) were still running at this checkpoint. This is not deployment evidence.

Decision: stop incremental margin reductions for now. Preserve the measured baseline and prioritize unresolved assurance and meaningful user-task evaluation over cosmetic changes.

## Direct geometry comparison

Baseline: PR #714 browser job [147790292880](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48154554276/job/147790292880), report SHA `66380341b0aa5d31467672448983932cba3d5b88`. Final: PR #722 browser job [147980415998](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48209088481/job/147980415998), report SHA `4960816ca7949449169dab60fcfdc6578aa717c3`. Both are CI merge-ref reports with dirtyWorkingTree=true; match by mode and viewport, not case index. CSS document coordinate deltas below are final minus baseline, at 100% zoom. Rounded geometry is not field telemetry.

| Mode | Width | Document delta (px) | First control delta (px) | Result CTA delta (px) |
| --- | ---: | ---: | ---: | ---: |
| Reduced motion | 320 | -282 | -243 | -281 |
| Reduced motion | 360 | -282 | -244 | -282 |
| Reduced motion | 390 | -281 | -244 | -281 |
| Reduced motion | 430 | -240 | -202 | -240 |
| Reduced motion | 768 | -96 | -96 | -96 |
| Reduced motion | 1024 | 0 | 0 | 0 |
| Reduced motion | 1440 | 0 | 0 | 0 |
| Reduced motion | 1920 | 0 | 0 | 0 |
| Animated desktop | 1440 | 0 | 0 | 0 |
| No JS | 320 | -281 | -243 | -282 |
| No JS | 360 | -281 | -244 | -282 |
| No JS | 390 | -282 | -244 | -282 |
| No JS | 430 | -240 | -202 | -240 |
| No JS | 768 | -96 | -96 | -96 |
| No JS | 1024 | 0 | 0 | 0 |
| No JS | 1440 | 0 | 0 | 0 |
| No JS | 1920 | 0 | 0 | 0 |

All 17 document heights non-increasing; 10 cases improved, 7 unchanged. At 390px, direct CTA reduction is 281–282px depending on mode (not a conversion rate). Comparison of #721 vs #722 shows zero change in document height, first control and CTA positions for all 17 normal-zoom cases.

## Commercial disclosure regression

Before: PR #721 browser job [147966809209](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48205073274/job/147966809209), 5/10 flagged cases; maximum overflow 126.52 painted px, 63 CSS scroll px. After: PR #722 browser job above, 0/10 flagged, max 0.02 painted px and 0 CSS scroll px. Mandatory gate uses <=2 painted px and <=1 CSS scroll px. Covers portrait/landscape/desktop CSS zoom 200%, production toggle and synthetic referral. Narrow zoom can legitimately increase vertical height for legibility. Native browser zoom, assistive technology and full WCAG conformance are not certified.

## Remaining risk and next priorities

- PR #722 Tests job [147980415510](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48209088481/job/147980415510) reports 116 suites / 1039 tests passing and TAD_PAYMENT_PRISMA_INTEGRATION_PASS. Issue [#707](https://github.com/tadtaxiadvertising/tad-dooh-platform/issues/707) remains open; later passes do not establish root cause of the historical exit 139.
- Independent Supabase assurance remains separate; no DB or infrastructure changes in this checkpoint.
- Complete exact-main CI and inspect any failure before further runtime work. Revisit payment assurance and reproducibility if the native crash recurs; do not weaken gates.
- Next CRO decision should use task-based usability testing and consent-compliant field metrics if available. Laboratory scroll geometry alone does not establish visitor conversion gains. Do not enable public signup or invent performance data.
- Preserve disclosures, route guards, keyboard and reduced-motion behavior, no-JS rendering, and financial calculations. No deployment, merge, credential changes or new dependencies in this documentation PR.
