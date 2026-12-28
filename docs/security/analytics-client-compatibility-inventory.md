# Analytics ingestion client compatibility inventory

**Review date:** 2026-12-28 UTC  
**Reviewed main commit:** `b9f2a4014f95e5f2a4238c559fa0af4dd230abbc`  
**Scope:** repository-tracked runtime callers, mobile GPS sync contracts, player proof-of-play delivery, and the boundary between raw analytics and billable playback evidence.  
**Execution boundary:** source inspection only. No live API requests, production database access, Supabase mutations, device actions, credential changes, or deployments were performed.

## Executive assessment

A repository-wide search and inspection of tracked runtime clients did not identify an in-repository caller of the public tablet analytics ingestion routes:

- `POST /analytics/event`
- `POST /analytics/batch`

Literal endpoint searches returned documentation references rather than a runtime client. The admin API wrapper uses analytics read/report endpoints; the tracked PWA, Flutter, and Android driver apps upload GPS through `/fleet/track-batch`; and the Player uploads playback evidence through `/telemetry/playback-batch`.

This is **not proof that no deployed legacy tablet, external integration, vendor app, or out-of-repository client uses the public analytics contract**. Do not require authentication or remove either public route until deployed-client and external-caller inventory is independently established.

A separate source-level compatibility issue was found in the Player proof-of-play path: the Player sends `X-Device-Id`, while the current playback controller requires `X-Tablet-Key`. The Player's current queue treats the controller's `success: false` response as an unacknowledged batch and retains the evidence. The P-256/device-key candidate code is explicitly unwired and does not currently bridge this contract. Production impact remains unverified because external ingress/header transformation and deployed runtime configuration were not inspected.

## Client inventory

| Runtime | Observed upload route | Payload / identity | Offline and ACK behavior | Analytics ingestion caller |
|---|---|---|---|---|
| Driver PWA | `POST /fleet/track-batch` | `driverId`, `deviceId`, `points[]` with coordinates and timestamps; cookie credentials included | IndexedDB; uploads bounded chunks; removes only the exact acknowledged snapshot after a complete receipt | Not found |
| Driver Flutter | `POST /fleet/track-batch` | `driverId`, `deviceId`, `points[]`; sends `X-Device-Id` | SharedPreferences queue; accepts receipt only when `input` matches and `count` is bounded; preserves failed/ambiguous batches | Not found |
| Driver Android | `POST /fleet/track-batch` | `TrackBatchRequest` with driver/device and points | Room-backed telemetry; deletes only acknowledged batch records; offline queue is retried in chunks | Not found |
| TAD Player | `POST /telemetry/playback-batch` | playback events; sends `X-Device-Id` | IndexedDB playback queue; requires full application ACK and successful local deletion before counting events as sent | Not found |
| TAD simulator | `POST /telemetry/sync`, `POST /telemetry/playback-batch` | sends `X-Tablet-Key` | Simulator only; no public analytics ingestion call found | Not found |
| Admin/shared API wrapper | `GET /analytics/*`, campaign report operations | dashboard/report queries | Not a tablet telemetry uploader | No event/batch write caller found |

### Source evidence

- Driver PWA: `apps/driver/hooks/useBackgroundTelemetry.ts` builds the `driverId/deviceId/points` payload, posts to `/fleet/track-batch`, and retains IndexedDB points unless the complete receipt is valid.
- Driver Flutter: `apps/driver-flutter/lib/core/sync/sync_engine.dart` posts to `/fleet/track-batch`; `sync_queue.dart` persists batches and acknowledges only after a validated receipt.
- Driver Android: `apps/driver-android/app/src/main/java/com/tad/dooh/driver/data/remote/TadApiService.kt` declares `@POST("fleet/track-batch")`; `TelemetryForegroundService.kt` documents Room persistence and offline retry.
- Player: `apps/player/src/playback-queue.ts` posts to `/telemetry/playback-batch`; its IndexedDB queue requires `success === true`, all events processed, and zero rejected before deleting records.
- Simulator: `apps/tad-simulator/src/generators.js` and `src/index.js` target telemetry sync and playback batch.
- Admin wrapper: `packages/services/api.ts` exposes Analytics summary, campaign, heatmap and report reads/actions; no `/analytics/event` or `/analytics/batch` uploader is present.
- API route definitions: `apps/api/src/modules/analytics/analytics.controller.ts` marks `event` and `batch` public; `apps/api/src/modules/telemetry/telemetry.controller.ts` separately implements GPS and playback ingestion.

## Finding: Player playback authentication header mismatch

**Status:** source-level incompatibility; production path not yet verified.

**Evidence**
- `apps/player/src/playback-queue.ts` sends `X-Device-Id` and does not send `X-Tablet-Key`.
- `apps/api/src/modules/telemetry/telemetry.controller.ts` reads `x-tablet-key` for both playback routes and returns `{ success: false, reason: "TABLET_KEY_MISSING" }` when it is absent. It then validates that key against the registered device's stored `authToken`.
- The Player checks the application-level response, not just HTTP status; it will not clear the queue for `success: false`. This correctly preserves evidence but means the queue cannot drain under the observed request contract.
- Repository search for `X-Tablet-Key` found the API controller, simulator and documentation, but no Player runtime caller.
- `apps/player/src/config.ts` and `apps/player/src/env.d.ts` expose the API URL but no tablet-key configuration.
- `apps/player/src/device-key-storage.candidate.ts` and `playback-signed-delivery.candidate.ts` are candidate modules, not an integrated credential issuer/guard path.
- `docs/security/playback-credential-issuance-contract.md` explicitly states that credential issuance and P-256 PoP authorization are design/candidate-only and that current playback still validates `X-Tablet-Key`.

**Impact**
- If no trusted ingress component injects or transforms the header, playback submissions are rejected at the application layer and remain queued.
- A growing durable queue can increase local storage pressure and leave verified playback evidence unavailable to reporting/billing workflows.
- Do not treat this as proof of a production outage: no production requests, edge/proxy configuration, deployed Player version, or device state were inspected.

**Do not apply a superficial fix**
- Do not copy a long-lived tablet secret into a public Player build or expose it through `VITE_*` configuration.
- Do not treat `X-Device-Id` as proof of device possession or blindly alias it to `X-Tablet-Key`.
- Do not clear, truncate, or reclassify queued playback events to make delivery appear healthy.
- Do not enable candidate P-256 code without a reviewed issuer, durable current-key authority, revocation/fencing, idempotent issuance, and server-side transaction rechecks.

**Required next steps**
1. Verify deployed Player versions and the actual edge/reverse-proxy request path, including whether any trusted component adds `X-Tablet-Key`. Inspect only configuration and aggregate evidence; do not expose key values.
2. Add a contract-level regression that compares the Player's actual request headers with the API's required authentication contract.
3. Choose one supported migration: restore a narrowly scoped legacy credential delivery mechanism with secure secret handling, or complete the reviewed versioned P-256 PoP issuance/verification path. Do not mix the two protocols or add an identity-only fallback.
4. Preserve all local queues during rollout. Require an idempotent full application receipt before local deletion.
5. Verify end-to-end in an isolated environment using a synthetic device, with accepted and rejected batches, retry after ambiguous failure, credential expiry/revocation, and queue persistence assertions.

## Analytics route migration guardrails

1. Keep `POST /analytics/event` and `POST /analytics/batch` behavior unchanged until external/deployed callers are identified.
2. Obtain a versioned inventory of actual deployed Player/tablet builds and external callers; repository search cannot provide this.
3. Capture representative payload shapes and retry behavior without collecting secrets, raw GPS, or unnecessary personal data.
4. Define the event allowlist, payload schema, stable event identity/idempotency, credential binding, per-device quotas, and compatibility semantics before implementation.
5. Expand server support first, migrate clients second, enforce only after measurable adoption and explicit retirement criteria, and contract the legacy route last.
6. Preserve the distinction between `AnalyticsEvent` and authenticated/verified `PlaybackEvent`. Raw analytics must never become proof-of-play or billing evidence.

## Verification

- Reviewed tracked source at main commit `b9f2a4014f95e5f2a4238c559fa0af4dd230abbc`.
- Searched exact public analytics route strings and inspected the tracked driver PWA, Flutter, Android, Player, simulator and shared admin API clients.
- Confirmed the source-level Player request/controller header mismatch by inspecting both sides of the HTTP contract.
- No tests were run because this is a documentation-only inventory.
- No application requests, production database operations, Supabase changes, device actions, credential changes or deployments were performed.

**Status:** repository-tracked analytics callers not found; external/deployed compatibility remains unknown. Player playback header contract requires isolated end-to-end verification before any remediation or protocol cutover.
