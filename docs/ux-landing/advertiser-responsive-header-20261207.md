# CRO VIS-ADV-01 — Responsive advertiser header

Date: 2026-12-07 (Dominican Republic). Base: `0192bd6d0c40e682f437215f495ceb3ac28d6417`.
Related: [CRO decision register PR #689](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/689), [baseline screenshot run](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379). No dependency on merging the documentation PR.

## Evidence / cause

CI screenshot audit identified login wrapping outside the header at narrow widths and encroaching on hero content at 768px. The source allows flex-wrap with block padding and min-height 94px (78px on mobile), but the later V6 white-canvas rules override height:auto with fixed 90px and 78px. Wrapped flex children can extend past the reserved header box. This mechanism was reproduced in an isolated Chromium 144.0.7559.96 fixture using the header DOM structure, representative SVG/logo geometry and relevant CSS rules, with network blocked. Fixture is not a Next build; actual fonts, global styles and complete page interactions remain to be tested.

| Fixture scenario | Child bottom outside header before (px) | After |
| --- | ---: | ---: |
| 320x844 | 34 | 0 |
| 768x844 | 13.30 | 0 |
| 390x844 CSS zoom 2 | 133.77 | 0 |
| 844x390 CSS zoom 2 | 189.02 | 0 |
| 1440x900 | 0 | 0 |

22 width/zoom cases tested; 15 exhibited baseline overflow; all 22 passed vertical containment and header/eyebrow separation after the candidate. Mobile disclosure Enter toggle exercised where visible. CSS zoom is a reflow stress case, not native zoom certification. No full checkout/build in this environment (GitHub DNS unavailable); do not claim full application or production verification.

## Decision

Restore height:auto at the V6 header declaration; remove the redundant fixed mobile height. Existing minimum heights, native details disclosure, CTA destinations, logo, spacing and desktop sticky behavior remain. For viewports at most 690px tall, make header relative so a wrapped header does not occupy the entire viewport during scroll; matches the existing short-viewport static narrative fallback. The pinned story offset at normal desktop remains untouched. No new dependencies, app state, auth, consent, pricing, referral, analytics or production writes.

## Regression gate

Extend existing local-only advertiser Chromium smoke with direct-child containment, hero separation, short-viewport flow, open mobile menu, all eight normal and no-JS widths and existing three CSS zoom scenarios. Absolutely positioned dropdown panel may extend below the header intentionally. Existing keyboard, links, no-side-effect, story and pricing tests remain. Validate exact-head CI and screenshots before merge; review header scroll behavior and native browser zoom manually. No evidence of a commercial conversion lift; this is a usability repair.

Rollback: close the PR without merge or revert its isolated commit. No database or infrastructure changes. Security audit configuration gap in PR #689 remains a separate release blocker.
