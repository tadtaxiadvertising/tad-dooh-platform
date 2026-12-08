# TAD CRO V6 — Phase 1 decision register and baseline

Date: 2026-12-07. Status: strategic draft; implementation blocked on evidence gates below. Baseline main: `0192bd6d0c40e682f437215f495ceb3ac28d6417`. No open PRs at initial inspection. Scope: public advertiser and driver landing only; advertiser first, driver as separate follow-up. No production changes, public signup activation, auth, API, financial, device, database, credential or deployment changes.

## 1. Evidence and limitations

- [Exact-main CI Quality Gates](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379), 2026-12-03: Summary, isolated landing logic/types and Chromium browser smoke passed (jobs 144045750811 and 144045751089); Docker builds passed. Historical CI, not a new execution in this session.
- [Responsive screenshot artifact](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379/artifacts/15689709083), expires 2026-12-08 05:57:56 UTC. Artifact recovered and sampled visually; see section 8 for scope and archive checksum.
- [Performance lab artifact](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379/artifacts/15689978694), expires 2026-12-17 05:57:59 UTC. Numbers transcribed from job log, not a new run.
- [Weekly Supabase audit](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47886051659), 2026-12-07: job 146863308081 failed with explicit “Supabase security audit configuration missing or invalid.” Treat as an independent security assurance gap. No verified RLS finding, compromise, or credential exposure inferred. Security owner must resolve and verify separately; no release promotion while unresolved.
- Public GET via available web reader could not retrieve advertiser or driver root. No production availability, deployed SHA, rendered layout or conversion data confirmed. Do not equate local smoke success with published site. Follow existing advertiser release-drift protocol; no production interactive smoke.
- No real user interviews, heatmaps, analytics exports or confirmed sales funnel available. All CRO findings below are hypotheses; no predicted conversion lift claimed.

## 2. Baseline performance (advertiser)

Same local initial-navigation reduced-motion protocol documented in [performance baseline](advertiser-v6-performance-baseline-20261127.md): Chromium, 390×844, CPU 4x, 150 ms latency, 200 KiB/s download, three fresh contexts.

| Metric | Nov 27 historical #592 | Dec 3 main |
| --- | ---: | ---: |
| LCP median ms | 1000 | 932 |
| FCP median ms | 1000 | 932 |
| CLS median | 0 | 0 |
| Initial JS gzip bytes | 175853 | 177191 |
| Route-exclusive JS gzip bytes | 72396 | 73733 |
| Initial CSS gzip bytes | 40064 | 39976 |

Dec 3 LCP samples: 932, 928, 948 ms. Small lab variation is not proof of improvement. No Lighthouse, real Android, INP or field p75 claim. Field targets: LCP ≤2.5 s, CLS ≤0.1, INP ≤200 ms at p75. Compare equivalent runs; retain raw reports and SHA. Prefer existing 60 KiB initial JS gzip delta comparison, not automatic new gate. Visual media budgets reuse [visual production brief](advertiser-v6-visual-production-20261127.md): hero ≤200 KiB, supporting still ≤150 KiB each, optional video ≤2 MiB with poster. Measure transfer sizes and decoding before adoption.

## 3. Audience and positioning hypotheses

Advertiser: business owners and marketing staff seeking understandable local advertising, control over spend and reporting. Driver: taxi operators seeking additional compensation with transparent conditions. Validate with interviews and observed tasks, not invented personas or stereotypes. Local imagery can establish familiarity but must not imply coverage. Spanish (es-DO), clear and respectful. Persuasion means informed voluntary choice; no false urgency, scarcity, proof, guaranteed earnings, sales, reach or attention.

Primary success once authorized: qualified advertiser requests per eligible visitor; secondary: simulator engagement, comprehension, approval and activated campaigns. With signup disabled, do not count login clicks or simulation as acquired customers. Driver: eligible incorporation requests, not gross registrations. Segment by role, device, acquisition source and consent; do not collect PII in analytics. Document denominator and consent bias. Validate available commercial contact channel before promising one.

## 4. Decision and copy matrix

| ID / location | Observed source at baseline | Candidate or decision | Why / hypothesis | Validation / guardrail |
| --- | --- | --- | --- | --- |
| ADV-H01 / H1 | “Tu marca no espera. / Va a su encuentro.” (content.ts) | “Anuncia tu negocio en pantallas dentro de taxis.” | Explicit category reduces interpretation; aspirational original is control | 5-second comprehension; no guarantee of lift; preserve heading semantics and release fingerprint tests |
| ADV-H02 / eyebrow | “PUBLICIDAD QUE ACOMPAÑA TU CIUDAD” (LandingPage.tsx) | Keep initially; consider “PUBLICIDAD DIGITAL EN MOVIMIENTO” separately | Category cue without redundancy | Evaluate after H1 test |
| ADV-H03 / lead | Explains in-taxi screens, QR and no-account simulation | Keep for first H1 experiment; later shorten if comprehension suffers | Isolate variable; current lead is specific | No new unsupported claim |
| ADV-H04 / hero CTA | “Simular mi campaña”, QR link, recorrido link | Keep primary #experiencia; test one secondary link or relocation in separate experiment | Reduce competing attention | Preserve anchor access, keyboard, tracking and actual destinations |
| ADV-H05 / proof | “Explora sin crear una cuenta. Datos ilustrativos y tarifas sujetas a validación.” | Keep caveats; test placement only | Reduce risk without obscuring conditions | No contractual implication |
| ADV-H06 / hero selectors | City, objective, optional brand name; city defaults sd | Keep current first test; later compare deferred controls | Progressive disclosure may help; personalization may also help | Preserve state, accessibility, no name in analytics; no city coverage claim |
| ADV-C01 / simulator | Existing estimateCampaignDetailed and signup link model | Keep shared pricing and draft boundaries; no new calculator | Avoid financial duplication | Regression tests; 1–15 screens, 1–12 months per draft contract; no assumption of discount eligibility |
| ADV-C02 / final action | signup gate selects onboarding vs login | Preserve; commercial acquisition path remains unverified with gate off | No misleading destination | Both fixture gate states; never enable production signup |
| ADV-F01 / FAQ | Existing tariff, QR, metrics and conditions | Keep factual content until business owner validates; distinguish impressions/reproductions/unique people | Resolve objections transparently | Verify prices against authoritative source before editing |
| DRV-H01 / hero | “Tus viajes pueden generar / ingresos adicionales.” | Keep as control; no immediate change | Existing copy explicitly states conditional value | Comprehension and eligible requests, not promised income |
| DRV-H02 / visual and choices | Approved local PNG, then screen/sales/referrals controls | Preserve existing mobile product-first order | Already addressed in prior work | DOM and geometry regression; see 13-driver-product-first-mobile-20261111.md |
| DRV-C01 / earnings | Existing DriverEarningsLab, conditions and gated register | Preserve financial semantics, three channels and approval | Trust and correct expectations | Existing arithmetic tests; no finance changes |

Evidence: apps/advertiser/lib/landing/content.ts, apps/advertiser/lib/landing/model.ts, apps/advertiser/components/landing/LandingPage.tsx, apps/driver/components/landing/DriverLandingPage.tsx. All proposed copy is unapproved for publication until evidence gate. Every later changed copy must have stable ID, exact before/after, location, audience, objective, supporting product fact, hypothesis, metric, validation, owner and result in this register or linked existing doc.

## 5. Asset and motion register (initial, not an exhaustive approved inventory)

| ID | Current component / asset | Purpose | Decision / risk | QA |
| --- | --- | --- | --- | --- |
| ADV-V01 | CityScene | Physical product and local context | Preserve until screenshot review; accurate screen behind front passenger headrest facing rear passengers | Responsive, alt/DOM, brand, physical plausibility, local context without coverage promise |
| ADV-V02 | TaxiScrollStory / StoryChapterArt | Explain journey through scroll | Reuse current motion/static variants; no duplicate story or new SDK | Natural scroll, reduced motion, no-JS, keyboard, CPU and visibility |
| ADV-V03 | PassengerQrStory | Demonstrate voluntary QR interaction | Keep controlled illustrative destination, no fabricated conversion | Valid destination and accessible static explanation |
| ADV-V04 | CreativePreview / CampaignJourney | Explain customization and campaign flow | Keep current interactions and separate illustration from actual data | Long names, consent, no PII, no contract claim |
| DRV-V01 | tad-driver-taxi-headrest.png via Next Image | Show physical device | Keep approved asset; no replacement solely for aesthetics | Intrinsic dimensions, one image, no crop or overflow |
| BRAND-V01 | Shared TADLogo and driver logo | Recognizable identity | Reuse actual tokens/approved variants; #FFD400 documented, no brown palette | Contrast and both backgrounds |

For each changed asset add source/provenance/license, version/hash, alt or decorative rationale, shot brief, target viewport/crop, format and measured bytes, review evidence and owner. Generated images are illustrations, not real client or operations proof. Existing motion uses Framer Motion/CSS; no new runtime rendering, autoplay audio, scroll hijack or dependency without measurable justification. Existing no-JS and reduced-motion fallbacks required. Every changed motion records trigger, meaning, duration, fallback and verification.

## 6. Phase 1 gate and next sequence

- Exact-SHA screenshot archive preserved and sampled (section 8). Complete normal-motion, native zoom, keyboard, consent and remaining manual accessibility checks in isolated browser. CI success alone is insufficient.
- Verify deployed advertiser semantic markers via existing read-only script and compare active release identity by authorized operator; driver similarly. Do not use local-only smoke against production.
- Confirm business offer, coverage, approval process, real contact route and current analytics consent/event mapping. Collect observed user tasks: what is TAD, where is screen, next step, cost/conditions. Initial qualitative sample 5 per audience as a starting point, not statistical proof.
- Inspect tests and release fingerprint coupling before any H1 change; update only expected text contracts, retain old version detection and guard against weakening tests. Approve one hypothesis at a time.
- Resolve security audit configuration gap separately before release. Phase 1 can continue with read-only/design work; no deploy.

Phase 2 first bounded candidate: advertiser H1 only, conditional on above review; preserve CTA, lead, state, motion, pricing and links, unless a tested contract requires coordinated update. Separate PR, no merge/deploy without authorization. Then evaluate hero action hierarchy; then visual/story; driver separate. No new design system wholesale.

Phase 3: baseline and compare comprehension, consented funnel and qualified outcomes. If traffic is sufficient, pre-register randomized A/B assignment, primary metric, minimum detectable effect/sample size, duration and guardrails (performance, errors, privacy and lead quality); avoid peeking and fabricated uplift. If low traffic, use qualitative observation, mark results inconclusive. Revert if critical regression or misleading claim; retain decision history.

## 7. Verification and rollback

Use existing reusable .github/workflows/landing-v5-checks.yml called by CI Quality Gates. Run exact-head locked install, isolated TypeScript, current landing/driver/referral/consent/release tests, builds and local-only Chromium smokes with fixture config and signup=false; test gate variants only in isolation. Review actual screenshots and performance artifact. No new dependency, database migration or production write. For this documentation-only change, verify one file diff and links; no runtime tests claimed newly run. Rollback: close draft PR or revert its documentation commit. Existing source of truth docs remain intact.

## 8. Visual evidence review — 2026-12-07

Recovered the exact-main artifact 15689709083 before expiration; 42 PNG files, ZIP 79,815,568 bytes according to GitHub metadata, archive CRC test passed. SHA-256 of downloaded ZIP: `6d4bdf1503f63db8326a62212461de990bb01ea7c404015959359769c83f7a3c`. Archive provided to project owner as a separate downloadable backup; not committed as a large binary. The main SHA remains unchanged. PR #689 was reported non-draft on reinspection; no status mutation performed in this review.

Method: full-page visual review of both 390 and 1440 px captures, first-viewport crops at 320, 390, 768, 1440, 390 no-JS and 390 portrait CSS zoom 200% first-viewport crop. Source review confirms normal screenshot context uses reduced motion and fixture config (scripts/landing-v3-smoke.cjs, scripts/driver-landing-smoke.cjs). Captures may reflect prior smoke interactions and lazy assets not yet decoded; cannot verify animation timing, fresh consent banner, pointer hit-testing, native browser zoom, actual production, or color contrast certification from these images alone. Remaining images preserved, not all manually reviewed. Current public web reader again could not access either canonical root; no outage or deployment identity inferred.

### Visual length (full-page screenshot dimensions; not user scroll time)

| Viewport width | Advertiser height | Driver height |
| --- | ---: | ---: |
| 320 | 16340 | 9830 |
| 390 | 15356 | 8766 |
| 768 | 12649 | 7887 |
| 1440 | 10892 | 6139 |

At 390, advertiser is ~75% longer than driver, which has a different objective; this is descriptive, not proof of abandonment or a target to shorten indiscriminately.

### Section-level findings and actionable tests

| ID / priority | Observed evidence | Interpretation / candidate | Acceptance |
| --- | --- | --- | --- |
| VIS-ADV-01 / P1 | 320/390 header places Ingresar on a new line directly next to eyebrow; at 768 it visually covers part of eyebrow. Same mobile arrangement without JS. | Possible header height/flow cascade conflict. CSS includes sticky header fixed heights and multiple breakpoint rules; exact computed cause not established. First bounded candidate: diagnose header geometry before copy experiment. | Reproduce in fixture Chromium, measure header child bounding boxes and eyebrow separation at 320/390/768/1440, menu open/closed and 200% CSS reflow; no overlapping or clipped content, native links and focus unchanged. |
| VIS-SHARED-02 / P1 | Fixed Configuración de cookies overlaps advertiser city selector in 390 capture; near proof at 768; driver overlaps lower taxi image/caption in 320/390 crop. | Visual overlap observed, click obstruction not yet established. Investigate shared CookieBanner and placement; do not hide consent controls or weaken privacy. | Fresh accept/reject and settings-reopen cases; scroll and hit-testing with keyboard/pointer; no control occlusion; consent persists and analytics opt-out honored. Separate change if reproducible. |
| VIS-ADV-03 / P1 hypothesis | 320/390 top 844 px contains H1, long lead, three CTA links, proof and city controls; physical product scene appears later. 768/1440 shows product adjacent. | H1 category clarity and mobile product visibility are two separate hypotheses; keep CTA dominant, preserve all functions; compare product-before-secondary-controls without duplicating DOM. | Five-second comprehension, CTA usage, reading order, no state loss, LCP/CLS. Test H1 separately from layout. |
| VIS-ADV-04 / P2 hypothesis | Current dark gold/brown-looking H1 and accents on white; CSS sets H1 span #765c00, yellow #fdcb01. Final card dark olive gradient. Driver uses brighter yellow on dark. | User preference excludes brown; brand token #FFD400 documented. Keep bright yellow for fills with dark text; black headings or validated high-contrast emphasis on white. No blanket color substitution; design token and contrast audit first. | Contrast per WCAG AA for text and controls; consistent TAD identity, white advertiser canvas and dark driver canvas retained unless validated. |
| VIS-ADV-05 / P2 hypothesis | Story reduced-motion fallback uses flat taxi, tablet and report vector cards; another four-step journey repeats part of product explanation. | Existing fallback works visually; improve realistic local illustrations and differentiate narrative (why) vs operational journey (how). No evidence of normal scroll motion quality from these captures. | Approved physical mounting reference, coherent local imagery, reduced-motion/no-JS equivalent, no duplicate information without purpose. |
| VIS-ADV-06 / P2 investigation | QR conceptual image is a dark empty rectangle in 390 screenshot, while visible in 1440 screenshot; component uses loading=lazy. | Potential capture timing/lazy asset issue or rendering defect, not confirmed production bug. | Scroll into view and wait for image complete and naturalWidth>0, compare same viewport and screenshot; preserve lazy loading if correct. Existing smoke already checks image loading in selected states; inspect capture timing. |
| VIS-ADV-07 / P2 | QR demo three stages and three explanatory cards; creative preview has two file-selection affordances with native English label in CI; campaign journey repeats tablet mockup. | Condense duplicated instructions without removing meaning; native file-control locale is environment-dependent, not necessarily Spanish-user defect. Preserve local-only media preview. | Spanish browser locale, one clear label, keyboard/file picker and file limits; no uploads or PII analytics. |
| VIS-ADV-08 / P1 hypothesis | Simulator follows multiple long chapters; default fixture subtotal RD$15,000; intro and result route to existing portal with signup off. | Keep anchor and financial caveats; verify conversion path separately. A simulator is not a lead. Do not change price, limits or referral rules. | Both isolated gate states, no login/signup regression; qualify actual authorized next step before new CTA; user-task time to estimate. |
| VIS-ADV-09 / P2 | Measurement explanation, five FAQ rows and legal footer present. Closing card invites existing portal access. | Retain distinction between playback, estimated impressions and reports; test clarity before compressing disclosures. | Facts verified, FAQ keyboard and no-JS, existing footer links, no unsupported claims. |
| VIS-DRV-01 / P2 hypothesis | Hero explicitly promises conditional opportunity; approved taxi with detail bubble follows intro and precedes channel choices on mobile. | Preserve existing title and product-first order; avoid replacing approved car without demonstrated need. Improve copy density only after testing. | 320/390/768/1440 DOM and visual order, no crop, product understanding. |
| VIS-DRV-02 / P2 hypothesis | Three benefit cards precede interactive three-channel calculator; result RD$5,000 combines RD$4,000 monthly example plus RD$1,000 event bonuses. Period distinction present. | Potential shorten benefit text, never conflate recurring income and one-off bonuses; preserve existing calculations. | User can explain both periods; arithmetic and eligibility tests; no guaranteed payout. |
| VIS-DRV-03 / P2 hypothesis | Process, prerequisites, approval card and six FAQ entries visible; final dual action separates existing account. | Keep conditions and access; replace vague benefits only if verified capabilities support clearer wording. | Correct next step with gate disabled and enabled; no new registration or PII channel. |

CSS zoom portrait stress captures are very tall (advertiser 48,821 px, driver 29,472 px); first viewport only reviewed. Native browser zoom, full keyboard sequence, normal-motion playback, computed contrast and actual mobile hardware remain open. Historical smoke pass is not a manual accessibility certification.

### Updated implementation order

1. Reproduce VIS-ADV-01 in isolated browser and inspect computed CSS; fix only header flow if confirmed, with geometry regression. This is a usability repair, not a CRO experiment. VIS-SHARED-02 independent; coordinate with shared-component owner and consent regression.
2. Once baseline is reliable, compare ADV-H01 literal category headline to original; do not simultaneously change imagery or CTA. Existing semantic release markers must be maintained/versioned with regression coverage. 
3. Evaluate mobile hero density and product placement, then brand-color review and motion/asset brief; preserve current working sections. Investigate QR image capture behavior before changing lazy loading.
4. Review simulator and conversion destination with business owner; gate unchanged; evaluate driver separately.

Phase 1 status: visual sample review and archive preservation completed, production release identity, user research, consented commercial baseline and live motion/accessibility validation pending. Security configuration audit still requires independent verification before promotion. No frontend change or new test execution in this documentation-only pass.
