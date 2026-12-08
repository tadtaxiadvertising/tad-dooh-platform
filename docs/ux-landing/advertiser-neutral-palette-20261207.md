# ADV-V04 — Public advertiser neutral shell / TAD palette

Date: 2026-12-07. Base 349eddff0ff1cb0a382ea0f9d853e6f328b50342. PR #696 merged with green exact-head CI (47964238817); new main CI still running at preparation. Related CRO register #689. Scope: public advertiser CSS shell, simulator UI accents and story text, not illustrations or global tokens.

## Evidence and rationale

The V6 white canvas currently uses ink-gold heading #765c00, section accent #987900, proof icon #806600 and simulator total #645000. The user explicitly rejects brown. The earlier V4 login hover sets yellow foreground while V6 sets yellow background but does not override the foreground; the cascade can result in poor contrast. This is source evidence, not a new rendered screenshot. Brand yellow #FFD400 is already a documented TAD theme token; logo SVG paint remains #FFC400 (unchanged). Use neutral ink #171717 for headings, numerical values, icons and controls, #525252 for auxiliary story labels, #FFD400 for selected city, primary actions and dark-panel focus. Neutralize two editorial panel gradients to solid #f5f5f5 and #141414. Preserve yellow for action surfaces; yellow on white is insufficient for text.

| Pair | Calculated contrast | Purpose |
| --- | ---: | --- |
| #171717 / #ffffff | 17.93:1 | Palette check |
| #171717 / #ffd400 | 12.52:1 | Palette check |
| #525252 / #f5f5f2 | 7.15:1 | Palette check |
| #ffd400 / #141414 | 12.87:1 | Palette check |
| #525252 / #ffffff | 7.81:1 | Palette check |
| #ffd400 / #ffffff | 1.43:1 | Do not use as text on white |

The selected city retains aria-pressed and gains dark border; login hover retains readable dark text. Neutral native range/checkbox accents avoid brown and preserve visible control states. Existing link hover gains underline. Story headings and chapter labels are neutralized in both static and animated declarations, including no-JS fallback. No text, layout, motion, imagery, creative sector palettes, pricing, authentication, consent or signup changes. Some warm secondary simulator surfaces and artwork remain intentionally outside this bounded change; audit them in a later separate visual pass. No claim of whole-page WCAG certification or conversion lift.

## Verification

Six contrast pairs calculated in isolation from actual chosen hex values; five intended usage pairs meet 4.5:1 and yellow on white is explicitly rejected. Extend existing node contrast tests and Chromium smoke with actual computed heading, total, city, hover, story and closing panel colors; update expected yellow focus to #FFD400. Full Node/Chromium tests and screenshot comparison at 320/390/768/1440, normal and reduced motion, remain pending. Native control rendering and all surrounding surfaces need review before approval. Revert isolated commit to rollback; no database or infrastructure writes. Supabase audit gap remains separate.
