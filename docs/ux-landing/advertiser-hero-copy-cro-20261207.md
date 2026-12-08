# ADV-H01 — Explicit advertiser hero copy candidate

Date: 2026-12-07. Base: `ae2efa70d9b58610274f38871064fcf6a70fe8d3`. Audit and decision register: #689. Header #690 and cookie settings #695 integrated; their PR CI passed. Post-merge main CI was still running at preparation. No production deployment or user-research evidence claimed.

## Decision and rationale

| ID | Before | Candidate | Reason |
| --- | --- | --- | --- |
| ADV-H01 | Tu marca no espera. / Va a su encuentro. | Anuncia tu negocio / en pantallas dentro de taxis. | Move the already-supported product category into the first heading; reduce interpretation and explain the physical placement. |
| ADV-H03 | Anuncia tu negocio en pantallas dentro de taxis. Con un código QR en tu anuncio, los pasajeros interesados pueden descubrir tu promoción desde sus celulares. Simula tu inversión sin crear una cuenta. | Con un código QR en tu anuncio, los pasajeros interesados pueden descubrir tu promoción desde sus celulares. Simula tu inversión sin crear una cuenta. | Remove only the sentence now in H1. Keep QR mechanics, voluntary interest and no-account simulator. |

This is a two-text-block treatment, not a pure H1-only experiment; the lead edit avoids verbatim duplication. Audience: business owners and marketing staff. Hypothesis: better unprompted five-second product comprehension and correct identification of the next step. Not a proven increase in conversion. No changes to CTA, images, animations, metadata, colors, simulator, pricing, links, consent, signup gate, authentication or data. Keep previous wording in historical records. No A/B runtime, dependency or tracking changes.

## Release and regression safety

Existing public release probe coupled the older headline to version detection and could match a paragraph or script payload. Retain identification of previous motion-v6 and pre-v6 as stale, and require the new exact H1 (one H1, hero-title ID) plus motion-story marker for motion-v6-cro. Default and strict milestone checks reject prior copy; existing QR/cabin/sector milestone remains required under --require-v6-582. This is a rendered-HTML marker, not a SHA or behavior proof. Existing transport and URL restrictions unchanged. Isolated JS classifier fixtures: 13/13 passed (current/previous/pre-V6, absent story/heading, decoy paragraph/script/comment/template, wrong id, duplicate H1, br variant). Full repository node tests and Chromium CI not run locally in this session; add actual H1 assertions in ordinary and no-JS smoke and keep all existing responsive/zoom/consent/financial checks.

## Phase 3 evaluation gate

Review exact-head CI and screenshot artifacts at 320, 390, 768, 1440; ensure title wraps without overflow, reasonable first-view hierarchy, intact CTAs and no regression in LCP/CLS on the existing lab protocol. Validate with at least five target advertisers per qualitative round (not statistical proof): expose candidate/control separately for five seconds; ask what the product is, where it appears and what next action is available, without prompting. Record comprehension counts and objections. Commercial baseline, authorized conversion destination and production release identity still unverified. If traffic supports an experiment, pre-register qualified requests per eligible visitor, assignment, sample size, duration and guardrails; otherwise label outcome inconclusive. No publish or merge until review; independent Supabase audit configuration remains a release blocker. Rollback: revert this single copy/contract change together, never revert fingerprint alone.

