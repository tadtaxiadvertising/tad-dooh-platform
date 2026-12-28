# Public analytics ingestion security review

**Review date:** 2026-12-28 UTC  
**Base commit:** `724805ad7cc00d585f63693edd0cbc0071aaa600`  
**Scope:** API route/controller/service behavior, global guards/throttling, Prisma model and existing regression tests.  
**Execution boundary:** source review only. No application requests, writes, database mutations, device actions or credential changes were performed.

## Executive assessment

The API intentionally exposes tablet analytics ingestion without a user JWT. The global Nest guards still apply the global throttler, and ingestion is persisted through Prisma/PostgreSQL rather than the Supabase public client. However, the ingestion contract does not authenticate a device, bind submitted events to a device credential, cap the batch item count, or restrict event types to an allowlist.

This creates a **P2 abuse and data-quality risk**: a caller can submit analytics attributed to a known device, and can submit a large batch within a single request. The single-event route can also create a pending device record for an unknown identifier and create operational alerts for selected event names. The current code does not promote unknown devices to active status.

Important boundary: these routes write `AnalyticsEvent`, not `PlaybackEvent`. The reviewed path does not itself create a verified playback event or establish a billable impression. Do not conflate untrusted analytics with proof-of-play or financial evidence.

## Findings

### [P2] Public tablet analytics ingestion accepts spoofable device attribution and unbounded batch cardinality

**Evidence**
- `apps/api/src/modules/analytics/analytics.controller.ts` marks `POST /analytics/event` and `POST /analytics/batch` as `@Public()`; both bypass the global `SupabaseAuthGuard`.
- The single-event structural check requires only a non-empty `deviceId` and event type. It does not verify possession of a device credential or bind the request to an authenticated device identity.
- The batch route accepts both an array and `{ events: [...] }`, loops through entries to check only the same minimal shape, and does not enforce a maximum number of events.
- `AnalyticsService.ingestBatchEvents` maps every submitted event and sends the entire array to Prisma `createMany`. It does not verify that the caller owns the device ID, validate campaign ownership, or apply an event-type allowlist.
- `AnalyticsService.ingestEvent` checks whether a device ID exists; if not, it creates a device in the initial/pending status, then stores the event. It never approves the unknown device.
- For single events, `low_battery`, `sync_failed` and `storage_fail` trigger `NotificationsService.createAlert` before the analytics row is written. Event names are not allowlisted at the controller boundary.
- `apps/api/src/app.module.ts` registers `ThrottlerGuard` globally with a default limit of 120 requests per 60 seconds. This is a coarse global/IP-oriented request limit, not a device identity or per-event quota; a single batch can contain multiple rows.
- `AnalyticsEvent` has a foreign key to `Device.deviceId`; a batch attributed to an unknown device will fail at persistence unless that device already exists. A known device ID remains spoofable because the request has no proof of possession.
- Existing `analytics-unknown-device-enrollment.spec.ts` tests confirm pending enrollment semantics and that a known device is not modified, but do not test the HTTP public-ingestion authorization boundary, batch cardinality, event allowlisting or device spoofing.

**Impact**
- A caller can pollute operational analytics attributed to another known device.
- Large batches can amplify database work and storage per accepted HTTP request. The global request throttle does not bound rows per request.
- Repeated critical event names on the single-event endpoint can generate notification/alert writes.
- Unknown identifiers sent to the single-event endpoint can create pending device rows; status remains initial and must not be interpreted as enrollment approval.
- This path is not evidence of a verified impression, because it writes `AnalyticsEvent`, not `PlaybackEvent`. Financial reporting must continue to rely on its independently verified proof-of-play path.

**Required remediation**
1. Preserve offline compatibility, but bind tablet ingestion to a device credential or signed batch proof. Derive the authoritative device identity from the credential and reject mismatches before any write.
2. Add a conservative, documented maximum batch count and validate the complete batch before database access. Return a non-success response for oversized batches so clients retain and split their offline queue; never ACK and silently truncate.
3. Apply a strict event-type allowlist and validate optional fields, timestamp bounds, coordinate ranges, campaign/device association and payload size. Keep raw telemetry distinct from verified playback.
4. Make critical alerts a server-side consequence of validated, authenticated device events; add deduplication/cooldown so retries do not create alert storms.
5. Add per-device and per-source quotas in addition to the global request throttle. Ensure proxy/IP tracking is configured correctly for the deployed ingress; do not treat IP throttling as device authentication.
6. Add controller/e2e regression tests for unauthenticated spoofing, credential/device mismatch, batch over-limit behavior, malformed event types, alert abuse, and offline retry preservation.
7. Instrument accepted/rejected batch counts and alert deduplication outcomes without logging secrets, GPS payloads or raw sensitive identifiers.

## Existing protections and constraints confirmed

- The global throttler is registered as an `APP_GUARD`; `@Public()` does not remove that guard.
- Unknown-device handling on the single-event service path uses the initial/pending status and includes a regression test that prevents it from becoming active.
- The playback proof path is separate: `POST /telemetry/playback` and `POST /telemetry/playback-batch` require `X-Tablet-Key`, validate the registered device and video, enforce timestamp/rate checks, and persist through `TelemetryService`. Do not weaken or bypass those checks to repair analytics ingestion.
- The driver GPS path has its own authenticated/offline-aware flow; this review does not propose changing it.

## Verification and deployment boundary

- Source files and existing tests were inspected at the base commit listed above.
- No code was changed, no tests were executed locally, no Supabase grants/policies were changed, and no production request was sent.
- This document is a source-level risk assessment, not proof of exploitation or proof that production is currently being abused.

**Status:** remediation not implemented; requires a separately scoped code change with regression tests. Production must not treat public analytics ingestion as authenticated device telemetry or financial proof-of-play.
