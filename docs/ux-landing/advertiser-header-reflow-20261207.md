# Advertiser header reflow — VIS-ADV-01 (2026-12-07)

Base: 0192bd6d0c40e682f437215f495ceb3ac28d6417; audit PR #689. Scope: public advertiser header only.

## Evidence → hypothesis → test → cause
CI screenshot artifact 15689709083 (exact-main run 47045985379) shows the Ingresar control spilling below the header at 320/390 and visually crossing the hero eyebrow at 768. The cascade retains flex-wrap and minimum heights from the cinematic layout but overrides height:auto with fixed 90/78px in V6. When a second row is needed, the header cannot grow. This is a layout defect, not a claim about conversion.

Local isolated Chromium 144.0.7559.96 test reconstructed the relevant header markup, SVG sizing, CSS rules and Spanish labels from the reviewed source, with an approximate font/reset; it did not run a full Next build. Network requests blocked. 10 widths (320,360,390,430,760,761,768,1024,1440,1920) at CSS zoom 1 and 2: 13/20 scenarios had header child vertical overflow before, 0/20 after. At 320, overflow 34px before, 13px clearance after; at 768, 13.3px before, 13px clearance after; at 1440 normal zoom header remained 94px. Native disclosure keyboard open/close exercised when visible. At 844x390 zoom 2, preliminary fixture expanded header to ~403px, greater than viewport height; this motivates non-sticky compact/short header. CSS zoom is not native browser zoom certification.

## Fix
Restore height:auto in both existing V6 declarations, retain min-height and native wrapping. Keep desktop sticky behavior when width >1050px and height >500px; compact/short headers scroll in normal flow so expanded rows cannot permanently cover content. No copy, routes, auth, registration flags, pricing, consent, API, player or shared styles changed. The breakpoint is a layout decision, not a CRO result.

## Verification
Extend existing landing-v3-smoke.cjs to check visible direct header children are vertically contained, initial hero starts below header, and compact vs spacious positioning, for existing eight responsive widths, no-JS and CSS zoom stress. Existing keyboard menu and anchor tests remain. New full-app assertions not executed locally; no full checkout/registry access in this session. Required exact-head CI logic, types, smoke, artifacts and manual review of responsive geometry and normal-motion/zoom navigation before merge. No production deployment. Roll back this PR if necessary. Independent security audit configuration gap remains a release blocker.
