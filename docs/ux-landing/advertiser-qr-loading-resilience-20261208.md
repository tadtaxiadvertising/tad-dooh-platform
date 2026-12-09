# QR editorial loading resilience — 2026-12-08

Base main `fd53994edf883430ce4106c0beeaacf14d329e90`. PR #710 merged; exact-head CI 48121918212 and subsequent main CI 48123983588 both successful. Main and open PRs reviewed before editing.

## Evidence → cause

In the 390 px PR #709 full-page CI screenshot the QR editorial plate was blank although the interactive scroll/decode gate passed. All three editorial images are lazy, the photo is hidden until matching cabin rendition and hand readiness, and the SVG image inherited an opaque background. The existing fallback itself depends on a network resource. Reproduced the empty pending state in isolated Chromium with both WebP renditions, hand asset and exact Git blob of the SVG (4a7e566db08e60ccee718d10e53bafa2c856913c). The isolated fixture uses the relevant current layout/CSS and simulated load/error callbacks; not the full React runtime. Loopback navigation was blocked by the local environment, so intercepted browser responses supplied the exact assets, not a real network or production connection.

## Smallest safe change

Add a decorative HTML/CSS underlay with inline ScanLine icon and visible Spanish label, painted before any images, and remove the SVG element's opaque background. Preserve original alt text, lazy loading, reserved ratios, photo readiness, all assets, six sectors, simulation, API/auth/consent and financial logic. No new state, dependencies, requests or media. When all resources fail a browser may still display its small native broken-image icon, but the plate is no longer empty. With working images the original SVG or photo paints over the underlay.

## Verification

Isolated Chromium: 32/32 scenarios at 320/390/960/961 px (8 old/new all-pending comparisons, 24 partial/total corrupt resource and JS-disabled cases). Old pending plate had zero yellow pixels; corrected plate contains the actual inline icon and label; released responses restore the photo. SVG remains usable if a photo layer fails; if only SVG fails photo still renders with JS. No horizontal overflow in tested failures. Visual inspection of 390 px before, pending, decoded photo, hand failure and total failure. This establishes the failure class, not the exact timing of the historical full-page screenshot.

Add source regression and browser tests on local Next production build for held SVG/hand requests, natural readiness, corrupt HTTP 200 image responses at both sides of breakpoint, no-JS total failure. Scope interception to exact same-origin asset paths; existing request/console guards retained. Before normal full-page captures, explicitly scroll/decode QR photo and restore scroll; no-JS captures scroll/decode SVG. No forced eager loading or timing sleeps. Full exact-head CI, screenshots and field performance remain pending. Revert this isolated PR if needed. Issue #707 and separate Supabase audit gap remain open. No merge, deploy or infrastructure changes.
