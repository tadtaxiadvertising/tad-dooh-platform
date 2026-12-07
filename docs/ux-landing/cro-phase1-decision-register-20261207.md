# TAD CRO V6 — Phase 1 decision register and baseline

Date: 2026-12-07. Status: strategic draft; implementation blocked on evidence gates below. Baseline main: `0192bd6d0c40e682f437215f495ceb3ac28d6417`. No open PRs at initial inspection. Scope: public advertiser and driver landing only; advertiser first, driver as separate follow-up. No production changes, public signup activation, auth, API, financial, device, database, credential or deployment changes.

## 1. Evidence and limitations

- [Exact-main CI Quality Gates](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379), 2026-12-03: Summary, isolated landing logic/types and Chromium browser smoke passed (jobs 144045750811 and 144045751089); Docker builds passed. Historical CI, not a new execution in this session.
- [Responsive screenshot artifact](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/47045985379/artifacts/15689709083), expires 2026-12-08 05:57:56 UTC. Artifact metadata confirmed; pixels not inspected in this session. Preserve or regenerate before relying on it.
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

- Preserve or regenerate exact-SHA responsive screenshots, inspect advertiser and driver at 320, 390, 768, 1440 px (also existing smoke widths), 200% zoom, keyboard, reduced motion and no-JS. Record annotated findings; CI success alone is insufficient.
- Verify deployed advertiser semantic markers via existing read-only script and compare active release identity by authorized operator; driver similarly. Do not use local-only smoke against production.
- Confirm business offer, coverage, approval process, real contact route and current analytics consent/event mapping. Collect observed user tasks: what is TAD, where is screen, next step, cost/conditions. Initial qualitative sample 5 per audience as a starting point, not statistical proof.
- Inspect tests and release fingerprint coupling before any H1 change; update only expected text contracts, retain old version detection and guard against weakening tests. Approve one hypothesis at a time.
- Resolve security audit configuration gap separately before release. Phase 1 can continue with read-only/design work; no deploy.

Phase 2 first bounded candidate: advertiser H1 only, conditional on above review; preserve CTA, lead, state, motion, pricing and links, unless a tested contract requires coordinated update. Separate PR, no merge/deploy without authorization. Then evaluate hero action hierarchy; then visual/story; driver separate. No new design system wholesale.

Phase 3: baseline and compare comprehension, consented funnel and qualified outcomes. If traffic is sufficient, pre-register randomized A/B assignment, primary metric, minimum detectable effect/sample size, duration and guardrails (performance, errors, privacy and lead quality); avoid peeking and fabricated uplift. If low traffic, use qualitative observation, mark results inconclusive. Revert if critical regression or misleading claim; retain decision history.

## 7. Verification and rollback

Use existing reusable .github/workflows/landing-v5-checks.yml called by CI Quality Gates. Run exact-head locked install, isolated TypeScript, current landing/driver/referral/consent/release tests, builds and local-only Chromium smokes with fixture config and signup=false; test gate variants only in isolation. Review actual screenshots and performance artifact. No new dependency, database migration or production write. For this documentation-only change, verify one file diff and links; no runtime tests claimed newly run. Rollback: close draft PR or revert its documentation commit. Existing source of truth docs remain intact.
