# Advertiser simulator copy consolidation — 2026-12-08

Base main `d3dfb98988b7e0bf52151f8548fc2c2b85e4566e`. PR #712 integrated with CI 48133012250 and Docker 48133012444 green. Main CI 48133998909 and Docker 48133998959 green. No overlapping open PR.

## Evidence and decision

The simulator already contains an introductory explanation, conditional portal hint, estimate disclaimers, a commercial conditions aside and a result CTA. The previous heading repeats the hero's brand-on-the-street proposition; the conditional hint repeats the non-reservation caveat in both states, and the aside repeats the separate production and tariff explanation. Shorten the eight exact text replacements only (123 to 85 whitespace-delimited words, including both mutually exclusive portal messages; not the total rendered page). Make the heading action-oriented. Keep all commercial boundaries visible in their existing DOM locations: no contracting/reservation/quotation, no guaranteed reach, approved rates and commercial confirmation, applicable taxes and availability, production off by default, modeled impressions distinct from verified views or unique persons, international benchmarks and referral discount not applied to the subtotal. Keep both portal states, all controls, calculation, routes, CTA analytics, consent, media and warnings unchanged. No hidden terms or upsell. Preserve existing benefits and section order.

## Verification

Exact-source transformation must be reversible to the original LandingPage blob; no behavioral code changes. Add source contract assertions for material disclosures, conditional copy, and both CTA destinations/placements. Extend existing browser arithmetic test to verify visible terms and commercial conditions before result CTA, without replacing any arithmetic or consent checks. Full exact-head CI and responsive visual comparison required. Word count is a source metric only, not evidence of scroll length or conversion improvements. No new dependencies, merge, deploy or infrastructure changes. Issue #707 and independent Supabase assurance gap remain open.
