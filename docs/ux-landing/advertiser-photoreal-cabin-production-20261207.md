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

## Prototype validation — 2026-12-07

User confirmed continuation of the reference. Source: synthetic ChatGPT ImageGen image, reference e49d560e-8ed1-4c05-a5d6-dea12675cede; no real hardware/site or location claim. Original 1536×1024, 2,747,542 bytes, SHA-256 `36bdf134a93164c93cce2e342b0f8aecce12f838c2e172bd4b41138756c04b0e`. Exports via Pillow WebP quality 85, Lanczos, method 6.

| File | Dimensions | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| cabin-desktop.webp | 1200×800 | 129412 | cc0e3c9ecd6e1ba42fa21f67b80953014148ebc9dd31cbc4186b99db821972b1 |
| cabin-mobile.webp | 880×880 | 113994 | 43b1f6b2caccb6bdb517967e92fe6926d8bf496cb1754ddac32f77621360f222 |

Screen opening estimated visually in original x=828..1270, y=449..720. Desktop uses full image, mobile crop x=560..1440, y=80..960; overlay percentages left/top/width/height respectively 53.90625/43.84765625/28.77604/26.46484 and 30.45455/41.93182/50.22727/30.79545. Layout aspect 3:2 and 1:1; screen ~1.63:1 (concept reference, not hardware spec). Use real DOM, not baked text, preserve source order. Actual captures at 390 and 1440 inspected, alignment appears plausible. Prototype uses a textual TAD demo marker, not a replacement official logo.

Isolated HTML/Chromium 144.0.7559.96: first attempt with breakpoint 760px produced three text-overflow failures at 768px for a 24-character wide brand. Changed prototype breakpoint to 960px (stacked layout with square crop) and added boundary tests at 960/961. Final 54/54 passed (320/390/580/760/768/960/961/1024/1440, three objectives, empty and 24 W brand); selected rendition, aspect, containment, screen overflow and viewport overflow checked. Two no-JS views and one simulated image decode failure also passed basic visibility. Local file and HTTP navigation blocked by environment policy; tests used page.set_content and embedded data URIs in fixture only. Delivered HTML uses relative local WebP files. No production or Next runtime performance claim. Prototype has basic error fallback only, no city selector, no actual analytics, no signup, no business state; full CityScene fallback, two cities, keyboard and zoom, CSP/middleware, decode/LCP/CLS, mounting review and exact-head CI remain required. Breakpoint choice is provisional; integrate based on actual hero width.

Owner package: tad-cabin-prototype.zip (ZIP CRC passed, SHA-256 a745841d1eb9f02fd1879c9bb1313826d23d23b6562e529c04cf7b29641ee05b), two WebP renditions, standalone HTML, PNG previews, JSON manifest/results, reproducible test and README. Delivered via chat, not committed. Local GitHub/npm DNS unresolved; connector create_blob accepts base64 string, no file-reference binary bridge available in this session. Do not hand-reconstruct a binary or commit a runtime source that references missing media. No runtime repository changes in this checkpoint. Next step: authorized checkout with binary access, verify hashes, integrate the optimized files and existing dynamic CityScene together in one reversible PR. No merge or deployment.

## V2 — Raised headrest mount (2026-12-07, Dominican Republic)

User requested a higher screen nearer the headrest and confirmed continuation. PR #699 has merged; main at review `5344c49461715a60d85ea14a5259dafaa42733fc`. New synthetic ImageGen reference a6883d04-7cd5-4d17-a070-a69d9cb086e3, 1536×1024, 2,552,649 bytes, SHA-256 `84f3f93b3986fbea163e151f9c43c299fd24f6193bf34fa7b92d85ea2a69160c`. This supersedes the first prototype image, not an approved hardware specification. The tablet is visibly closer to the headrest, with bracket and screen clear; manual physical installation review still required. Original screen opening was approximately (828,449)-(1270,720); V2 uses conservative inside-edge rectangle (814,375)-(1258,644), center 75px higher. Mobile crop now (560,0)-(1440,880) to retain the full headrest. Do not reuse V1 overlay coordinates.

| Asset | Dimensions | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| cabin-desktop.webp | 1200×800 | 108546 | 83e893396e6bff49c1885f22ddbb4d2905416605272eb01cd8a4c8f83fa4aa0f |
| cabin-mobile.webp | 880×880 | 91240 | ae24e953b5511fe21310167a9d90fd69b0193fb997ee9975391c995b68ce65a7 |

Desktop left/top/width/height percentages 52.99479167/36.62109375/28.90625/26.26953125; mobile 28.86363636/42.61363636/50.45454545/30.56818182. Original aspect 3:2, mobile crop square, active screen ~1.65:1. Actual standalone Chromium 144 tests rerun: 54/54 (nine widths, three objectives, empty and 24-character names), two no-JS and one simulated image-failure check passed; inspected 390 and 1440 screenshots. Same scope limitations as V1, no Next build, city state, deployment or actual LCP claim.

New portable binary-only Git patch `tad-cabin-assets-v2.patch`, SHA-256 `2747fcaef5c144448c4a40a4c7a4ce40df9533048dcbcbf7a5d53e4154a8643c`. Verified apply --check, apply, byte-for-byte asset match and reverse in a temporary Git repository. Proposed paths `apps/advertiser/public/tad-cabin-desktop-v2.webp` and `apps/advertiser/public/tad-cabin-mobile-v2.webp`. Both absent in current main. Bundle `tad-cabin-prototype-v2.zip` SHA-256 `e1e211f101468a4650eb53e5967a883d6b2c2f981701974bdf1e4c2d084b26e9`, CRC verified, provided to owner outside GitHub. Patch is not applied to the remote repository.

Integration remains atomic: assets plus CityScene and tests in one PR. Middleware source at reviewed main has an exact public path for qr-passenger-journey.svg, but no generic WebP exemption; add only the two verified public media paths, test guest 200/content-type/no redirect and preserve private route protections. Keep current art fallback, both city choices, dynamic DOM, consent and pricing. No external hosting or base64 runtime. Direct Git DNS and binary-file bridge remain unavailable here. No runtime code or production changes in this documentation checkpoint; full CI and physical mount approval pending.

## V3 — Display behind the headrest (2026-12-07, Dominican Republic)

User supplied a mounting reference with the screen higher, then confirmed continuation after the new synthetic image. V2 documentation PR #700 merged; current main `1e1b430a3108b59c3136e2bf92385e601ba34819`. V3 supersedes V1/V2 for the visual prototype. ImageGen reference f3249142-fccd-491d-bf79-7d5efed261ae, original 1448×1086, 2294219 bytes, SHA-256 `c976e9a50a6f9bf7c790b0cb387f999a44000df6983f9f406d6e5c74a832076a`. Screen is visibly in front of the back of the headrest, with mounting posts below. This is a visual direction, not certification of a real installation, actual fleet, hardware or verified Santiago location. Do not claim city authenticity; exterior art still needs a local reference.

Original synthetic image included English advertising, unsupported audience claims and an unverified QR. Neutralized the complete baked-in screen artwork using an opaque polygon in image preprocessing (639,160),(1080,163),(1075,431),(639,431); keep surrounding bezel and cabin. Use conservative active DOM rectangle (644,166)-(1073,427), ratio ~1.64. No QR or original commercial text in exported images; checked mobile and desktop previews visually. The live creative is Spanish and uses TAD yellow; the textual demo mark is not the official logo. Desktop crop (0,0)-(1446,964), mobile crop (460,0)-(1360,900); preserve full headrest. Pillow Lanczos/WebP quality 85, method 6.

| Asset | Dimensions | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| cabin-desktop.webp | 1200×800 | 84698 | c0cea9992da84d0ef5bca799064316b22b11c39cdde56ef5c9d84c3aed0545b9 |
| cabin-mobile.webp | 880×880 | 63644 | 7735f903933a0dcca29d02b69d5d7b514e6d663d99040dcc77fece1b6a2b5602 |

Overlay left/top/width/height percentages: desktop 44.53665284/17.21991701/29.66804979/27.07468880; mobile 20.44444444/18.44444444/47.66666667/29.00000000. Do not reuse previous coordinates. Chromium 144.0.7559.96: 54/54 representative standalone cases passed (9 widths, 3 objectives, empty and 24 W brand); 2 no-JS and simulated image failure passed. Tests use data URIs only within isolated fixture; standalone HTML uses local WebP. No actual Next build, city selection, analytics, real device or LCP verification. No full WCAG or mounting certification. Actual mobile/desktop screenshots inspected. Desktop and mobile weights within 200 KiB budget.

Portable binary-only patch `tad-cabin-assets-v3.patch` SHA-256 `fb3dbb7d44dbd000693844125fa28500071c06d2ac3c0ce3c26b7fd872c44940`; adds `apps/advertiser/public/tad-cabin-desktop-v3.webp` and `apps/advertiser/public/tad-cabin-mobile-v3.webp`. Apply check, apply, byte comparison and reverse verified in temporary Git repository. Bundle `tad-cabin-prototype-v3.zip` (835019 bytes), SHA-256 `afa95ea720e48ccfc9106f5bf0d90f89b433bfe89a5dd11b11687037f51e2d6f`, CRC passed; delivered outside repository. Do not apply earlier V1/V2 patches. Include assets and runtime integration together in one reversible PR, exact middleware allowlist only, fallback, real city state and all previous CI contracts. Local direct Git DNS still unavailable; no binary file reference input on GitHub blob connector. Patch not applied remotely. No production, financial, consent, signup or infrastructure change. Physical review and full CI remain pending.

## ADV-V02-A — Exterior taxi shot / Santiago-inspired continuity

Checkpoint: main `1e1b430a3108b59c3136e2bf92385e601ba34819`, #701 still open. Rechecked both V3 WebP SHA-256 values and binary patch SHA-256 against the preceding manifest; all match. ZIP CRC clean. Git direct access still fails DNS; no assets or runtime changes in main. This next shot is an independent concept, not a workaround for the pending V3 integration.

**Narrative job:** establish the vehicle and real-world mobility context before transitioning into the already approved headrest-aligned cabin. Show an ordinary professional ride, not a futuristic fleet, a roof-mounted advertising unit or a vehicle wrap. Visual local reference: the commercial street context of Santiago's Av. 27 de Febrero (see [local reporting](https://diariocibao.com/reabren-tramo-clave-de-la-avenida-27-de-febrero-en-santiago/) and [street/commerce reference](https://norterealestate.com.do/propiedades/330-local-plaza-internacional)). Use reference descriptions only; do not copy third-party photographs or claim a geolocated photograph. The V3 interior does not establish a specific make/model or exterior color. Select a neutral graphite/silver compact four-door sedan with dark interior as a proposed continuity reference; not a real TAD vehicle specification.

| Attribute | Art direction and acceptance |
| --- | --- |
| Frame | Cinematic landscape 16:9, eye-level or slightly low rear three-quarter passenger-side tracking view. Keep entire car within central 65% width for mobile crop. |
| Environment | Santiago-inspired commercial avenue: low/mid-rise concrete and glass buildings, modest storefronts, palms, street trees, typical Dominican traffic and warm daylight. Avoid invented landmarks, Manhattan-style skyline or New York yellow cab styling. |
| Vehicle | Contemporary everyday sedan, realistic wheels, mirrors and body reflections. No branded badges, fabricated fleet numbers or identifiable plates; dark headrests consistent with V3. |
| Light | Natural daylight, neutral blacks/greys; no sepia or brown color grade. Moderate background motion, vehicle sharp. |
| Commercial truth | No fictitious rider count, price, coverage, client, QR or fabricated endorsement. No claim of a real trip; synthetic concept clearly identified in surrounding DOM. |
| Continuity | Keep proposed body color, body geometry, wheel style, window trim, daylight direction and cabin V3 elevated tablet placement in future shots. Next transition: camera moves toward rear passenger window, then cut into V3 cabin. |
| Export | Original image retained outside runtime; supporting local WebP ≤150 KiB per rendition, aspect ratio reserved, lazy loaded, static reduced-motion and no-JS fallback. Verify decoded bytes, crop, geometry, mobile CPU/LCP/CLS and existing scroll narrative before adoption. |

No new runtime PR until an actual asset can be reviewed, optimized and transferred with verified hashes. No pricing, authentication, consent, analytics, signup, data or production changes. Exact vehicle continuity and hardware mounting still require owner review. The exterior shot is a creative candidate, not a claim of an existing deployed fleet.

## ADV-V02-A — Exterior / cabin sequence prototype validation (2026-12-07, Dominican Republic)

#701 merged. Main at review `f49e25ab71cd3884c5bab10e35e5b118c2f840b4`. User confirmed continuation after exterior generation. ImageGen reference 7ab1f4d7-3297-4286-ba6d-7965d1cd407e, original 1672×941, 2511525 bytes, SHA-256 `20e3f9a7de8632bd1175098fa27dc97de281c139d355db133f5cfeffdd7d8382`. Graphite four-door sedan and commercial street, synthetic Santiago-inspired scene; distant monument-like silhouette is not verified, exact vehicle/cabin model match and physical installation remain unverified. No commercial badges or claim of fleet ownership. Desktop 16:9; mobile crop 4:3 keeps full car while reducing peripheral detail. Pillow Lanczos/WebP quality 85, method 6.

| Asset | Crop (source px) | Dimensions | Bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| taxi-exterior-desktop.webp | 0,0,1672,941 | 1200×675 | 147992 | 6b0a5ef585f3b78b2ee1b3b111005b70d0544c13f487246d80f92697dbc6a17c |
| taxi-exterior-mobile.webp | 200,0,1454,941 | 960×720 | 121832 | 9dca7bcfcef635fb4d6f81cc466421cfdf9dc376fbf401af22e9c18ecad8510e |

Both decode and meet 150 KiB per-rendition budget. Standalone narrative: proposition and local CTA, exterior (purpose: place ad in mobility context), cabin (purpose: reveal physical passenger screen), optional creative controls (purpose: allow interaction after product explanation). Retain V3 images and overlay, Spanish copy, conceptual labels, no fake QR or unsupported reach claims. No scroll pinning, animation runtime or external dependencies in the prototype; natural reading order, lazy image loading, reserved aspect ratios, exterior error message with cabin still available. Prototype-only CTA targets controls and is not a lead event. Existing production hero product-first decision remains unchanged; exterior-first applies only to this isolated narrative candidate.

Chromium 144.0.7559.96: 54/54 combinations at 320/390/580/760/768/960/961/1024/1440, three objectives, empty and 24 W brand, correct image renditions, scene order, overlay containment, no horizontal overflow. Two no-JS views and one simulated exterior decode failure passed. First test script run had a Python syntax typo corrected before successful execution. Actual 390 and 1440 captures reviewed. Test uses embedded data URI only in set_content fixture; shipped HTML references relative local WebP. No network/LCP or full Next.js verification, no accessibility certification. Selected image pair totals 232690 bytes desktop / 185476 bytes mobile (cabina V3 + exterior, not observed transfer). Ensure final production keeps hero priority and lazy supporting art, not both renditions downloaded.

Portable binary-only exterior patch `tad-exterior-assets-v1.patch`, SHA-256 `b4e0db338a0792f124892c319b8b77e81f337cc7d1df127d7dc948443836a826`, adds `apps/advertiser/public/tad-taxi-exterior-desktop-v1.webp` and `apps/advertiser/public/tad-taxi-exterior-mobile-v1.webp`. Apply check, apply, byte match and reverse verified in temp Git. Bundle `tad-story-prototype.zip` 2683763 bytes, SHA-256 `1919a2f99b5c089365ff0dfdf94caba8edbdac318c6387685f8b2917b06c83a1`, CRC verified; includes HTML, four WebP, preview screenshots, manifest, test, prep script, README and exterior patch. Provided to owner outside GitHub. Direct Git DNS remains blocked. No binaries or runtime changes on remote; no merge/deploy. Next: QR passenger scene with same elevated tablet, clearly illustrative and no unverified QR; then actual atomic integration, exact media allowlist, no-JS/fallback and scroll motion verification. Independent Supabase audit gap remains.

## ADV-V02-B — Passenger QR editorial shot: creative QA rejection (2026-12-07, Dominican Republic)

#702 merged; main reviewed `13a9ee87c4d37e4f74e1030a97e97b91fd879bd1`. Reviewed actual PassengerQrStory.tsx (blob `df521b40eab9937daa047ba23e50f64dabcf8f9c`): six existing sector examples, brand name limited to 24 characters, local selected/scanned state, decorative non-scannable symbols, reset when sector changes, and an explicit no-camera/no-data demonstration. Preserve this implementation. New photo is an editorial supporting asset only, not a replacement for the functional demo or a new QR destination.

Two synthetic candidates were generated and inspected; both original PNGs decoded and passed Pillow image verification. Neither is approved:

| Candidate | Original dimensions / bytes | SHA-256 | Rejection |
| --- | --- | --- | --- |
| ImageGen 43e48bf0-9ab9-48c1-90f7-445c551bd8f4 | 1672×941 / 2281228 | de72f809d9405fb1440f0fc7883c993fcd0fd0f013a794d3219e5321594e937d | Tablet drops below headrest instead of overlapping its rear surface as in accepted V3; generated TAD mark is not verified official logo. |
| ImageGen 7506a96b-f6de-4b64-9fa0-fd20012f431a | 1672×941 / 2349421 | 63664abd1a30927a85305a4cdd6e4213eefdb6f185e8605ee8e017011057e12f | Multi-panel poster instead of single editorial shot; unverified QR-like marks, fictional discount/branding, unsubstantiated benefit copy, altered exterior livery and lower mount. Do not scan, publish or repurpose as approved ad. |

Decision: fail closed on visual continuity and commercial truth. Do not optimize, commit, integrate, or expose either candidate as a production resource. The generated images are not evidence of actual hardware, a real customer, coverage or measured engagement. Existing SVG and interactive controls remain unchanged.

Next acceptance gate for a single-shot replacement: use V3 as fixed geometry reference; top edge of landscape tablet overlaps rear headrest surface, mount posts below screen visible, no device dropped to seatback, no occlusion of hands or phone. Rear passenger voluntarily aims phone at tablet, driver remains attentive. One 16:9 photograph-like frame, neutral cabin, daylight; blank screen surfaces or explicitly decorative non-code marker; no baked logo, claim, QR, prices, CTA or text. Overlay exact approved Spanish restaurant creative and official repository mark separately, never rely on generated branding. Preserve existing no-data/no-camera interaction, alt and conceptual caption. Check crop and decoded size ≤150 KiB per rendition, visual mount comparison to V3, no-JS/reduced-motion and error fallback before adoption. No new runtime PR or binary upload until acceptance; direct binary transfer blocker from preceding checkpoint remains. No changes to application, consent, signup, pricing, telemetry, data or production. Independent Supabase audit gap remains.
