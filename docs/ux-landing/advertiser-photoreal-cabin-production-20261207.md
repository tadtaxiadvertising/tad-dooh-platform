# ADV-V01 — Photoreal cabin hero production checkpoint

Date: 2026-12-07. Main at review: `657bb2f52f1be962995a6ad9b3e77aefc2531b90`. Source of screenshots: PR #698 exact head `b1e3d6b2173206aa3092838b7011d51074d29c65`, [CI 47969941269](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47969941269), artifact 16128305364. All 42 PNG files recovered; ZIP CRC passed; SHA-256 `bee4697ebd56823244c756756222a1ccc80469bab303ca6dd35653d82ee4d154`. Compare historical 0192bd6d artifact 15689709083. Not production, no new full build in this session.

## Observed visual evidence

- At 390px, old scene begins around y=942, current scene around y=799 (approx. 143px earlier, combined effect of intervening header/copy/palette/cookie/layout changes; not isolated causal effect of #698). The product precedes city selectors in current capture. The top of the product scene is near the bottom of an 844px viewport; no claim the whole device is visible above fold.
- At 1440px, current copy and scene share first grid row; editor/city controls follow. The outer cabin backdrop is olive/brown tinted despite the neutral shell. Current CSS gradients and polygon city/window/passenger silhouettes are visibly conceptual. The device outer rectangle in 390px capture is roughly 220x200px, near-square, unlike the landscape treatment in the story. Physical hardware aspect ratio is not independently confirmed.
- The earlier driver hero shows an approved gray sedan plus a separate circular headrest detail. Keep that asset unchanged; it is useful for mounting reference, not suitable as an advertiser cabin backdrop because its exterior composition and existing baked-in screen would conflict with the live creative.

## First shot: ADV-V01-A, cabin from the rear passenger seat

Commercial objective: communicate where the advertising display is mounted in one glance, before customization. Not a claim of measured attention or service coverage. Editorial photograph-like synthetic reference: ordinary late-model gray sedan used as a taxi, black/charcoal upholstery, eye-level rear-seat camera, headrest and mounting brackets physically plausible, tablet landscape with a front-facing blank matte screen positioned on the back of the front passenger headrest; driver position separate on left. Dominican urban street glimpsed through glass, Santiago-inspired low-rise commercial buildings, palms, daylight, no named landmark or claim of a real location. No visible personal data, license plate, faces, commercial brands, fake QR, baked-in logo or advertising copy. Neutral shadows, no sepia/olive wash, no futuristic car. Landscape shot 3:2; leave framing margin for mobile crop. Asset is concept art, not a photograph of deployed TAD hardware or an actual trip.

Keep the existing interactive creative as HTML: objective, brand name, city selection, preview caption, live display and accessibility name. Do not bake the display contents into the image or introduce duplicate control sets. Candidate plate must have a nearly frontal, rectangular screen opening and sufficient crop-safe area; use measured screen geometry per actual exported rendition, not assumed coordinates. If the screen cannot be reliably aligned at each viewport, reject the plate rather than stretch or obscure the mount. No dynamic color/geo manipulation that makes the same photo appear to document two actual cities. Existing city changes remain illustrative. Approved TAD logo from repository only, if required in subsequent DOM artwork.

## Export and acceptance

| Gate | Requirement |
| --- | --- |
| Provenance | record synthetic generator, date, reference rights, original image hash and crop/export hashes; no unsupported real-world claim |
| Asset | one local optimized still for initial candidate; max 200 KiB transfer hero, supporting stills max 150 KiB each; actual encoded dimensions and bytes recorded |
| Geometry | inspect actual screen corners, mounting and full crop at 320/390/768/1440; no near-square stretch or hidden mount; 200% zoom |
| Interactive | 24-char brand, all 3 objectives and 2 cities, correct displayed text, no persistence or analytics leakage |
| Fallback | existing CSS art retained until approved photo is decoded; no-JS, reduced motion and load-error render readable content; no remote runtime fetch |
| Performance | compare same lab protocol from exact prior artifact, 3 fresh contexts, LCP/CLS, initial JS/CSS and transfer; no field or conversion claim |
| QA | existing release marker data-cabin-illustration and all browser gates unchanged unless deliberately versioned; review binary diff, CSP/asset routing and screenshot evidence |

## Sequence after approval

1. First cabin reference only; no external assets or production writes. Concept candidate is not an approved asset and is not part of this docs PR.
2. Validate/encode actual image and upload verified binary via a trusted checkout or explicit binary bridge. No base64 text blob in TS/CSS; no fake asset or external CDN workaround.
3. Integrate single approved plate into existing CityScene with responsive crop and preserved DOM display. Check no duplicated display, old fallback and all interaction contracts.
4. Only then produce related exterior taxi and QR scenes using same vehicle and visual continuity, then motion pass. No changes to driver image, pricing, consent, signup, auth, financial or offline logic. No merge or deploy in this checkpoint. Supabase audit gap remains.
