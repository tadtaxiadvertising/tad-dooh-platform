# Player playback authentication contract gap

**Review date:** 2026-12-28 UTC  
**Reviewed main commit:** `91140953428fb0b95657fb21043820c2d8cac7f8`  
**Severity:** Potential P1 delivery blocker; production impact unverified  
**Scope:** tracked Player request, NestJS route metadata, global authentication guards, CORS, container networking, and E2E coverage.  
**Safety boundary:** source-only review. No production API requests, device actions, credentials, database/Supabase changes, or deployments.

## Executive finding

The tracked Player cannot satisfy the tracked playback API authentication contract as currently written.

This is broader than the `X-Device-Id` versus `X-Tablet-Key` header mismatch:

1. The Player sends neither a Supabase `Authorization: Bearer` session nor `X-Tablet-Key`.
2. `TelemetryController` has no `@Public()` annotation at class or playback handler level.
3. `SupabaseAuthGuard` is registered globally and denies requests without a valid Bearer session on non-public routes.
4. If the request passes the global guard, both playback handlers separately require `X-Tablet-Key` and validate it against the device's stored `authToken`.
5. The Player sends only `X-Device-Id` as its device identity header.

Therefore the source-level request/route contract is incompatible at two authentication layers. If deployed versions match this source and no external gateway supplies a trusted authentication mechanism, playback batches will be rejected before persistence and the Player will retain its IndexedDB queue. This is a potential P1 delivery/billing-evidence availability issue, **not proof of a current production outage**.

## Evidence

### Player request

- `apps/player/src/playback-queue.ts` posts directly to `${env.API_URL}/telemetry/playback-batch`.
- Its headers are only `Content-Type` and `X-Device-Id`; no Authorization or X-Tablet-Key is present.
- `apps/player/src/config.ts` exposes API URL and public configuration but no device auth credential.
- `apps/player/.env.example` points to the external API domain `https://tad.api.ibusiness.com.do/api/v1`; this does not reveal deployed routing or gateway behavior.
- `Dockerfile.player` builds the Vite bundle and serves static files through Nginx. The Dockerfile does not define an API reverse proxy or authentication-header injection.

### API authorization

- `apps/api/src/modules/telemetry/telemetry.controller.ts` declares `@Controller("telemetry")`; there is no `@Public()` on the class or either playback handler.
- `apps/api/src/app.module.ts` registers `SupabaseAuthGuard` globally through `APP_GUARD`.
- `apps/api/src/modules/auth/guards/supabase-auth.guard.ts` uses deny-by-default behavior: non-public routes require a valid Bearer session.
- `recordPlayback` and `recordPlaybackBatch` read `x-tablet-key`; each returns `TABLET_KEY_MISSING` when absent, then checks the key against the registered device's stored `authToken`.
- `apps/api/src/main.ts` lists `X-Device-Id` and `X-Tablet-Key` in CORS allowed headers. CORS only controls browser permission to send a header; it does not create credentials, authenticate the request, or rewrite one header into another.
- Repository-tracked web API proxies forward incoming request headers; no reviewed proxy code injects `Authorization` or `X-Tablet-Key` for Player playback. The Player's own Dockerfile does not route API requests through those Next.js proxies.

### Existing test coverage gap

- `apps/player/tests/e2e/3g-sync.spec.ts` intercepts `/telemetry/playback-batch` with Playwright `page.route`; it does not exercise NestJS or its global guards.
- The success-path test asserts `X-Device-Id` exists and then mocks `{ success: true }`.
- The failure-path test mocks `{ success: false, reason: "TABLET_KEY_MISSING" }` and correctly asserts that the offline queue is retained.
- Thus current E2E coverage verifies queue ACK semantics, not end-to-end authentication compatibility.

## Impact and uncertainty

**Potential impact if deployed code matches the repository:** playback batch submissions are denied at the global auth layer due to missing Bearer credentials; even if an upstream mechanism satisfies that layer, the controller still requires the legacy tablet key. The Player retains pending proof events, so evidence availability can degrade over time and local storage pressure can rise.

**Not yet established:** the deployed Player build/version, API deployment commit, external API gateway configuration, whether the gateway authenticates devices or transforms requests, actual API responses, and whether production queues are growing. The external API domain is outside this repository's source evidence. Do not infer an outage or a specific rejected-request count.

## Safe remediation constraints

- Do not mark the playback endpoints `@Public()` merely to bypass Supabase authentication.
- Do not alias `X-Device-Id` to `X-Tablet-Key`; identity is not proof of possession.
- Do not embed a shared or per-device long-lived secret in `VITE_*` variables or a public static bundle.
- Do not disable global guards, weaken controller validation, or add anonymous fallback.
- Do not clear or truncate IndexedDB playback evidence on authentication failure, expiry, network uncertainty, or partial ACK.
- Do not treat raw AnalyticsEvent records as billable PlaybackEvent evidence.
- Candidate P-256 / credential-authority code is not an integrated production issuer/guard. Do not enable it without the reviewed authority, enrollment, rotation, revocation/fencing, idempotent issuance, and transaction-level authorization checks.

## Required verification and work plan

1. **Deployment evidence:** identify deployed Player image digest/build version, API image digest/commit, and actual external gateway route. Obtain configuration and header-presence evidence without exposing secret values.
2. **Synthetic isolated reproduction:** use a disposable device and test credentials to capture the current request path and exact API rejection layer. Do not use production devices or production keys.
3. **Contract tests:** add an API integration test that exercises global guards plus controller validation, and a Player/API contract test that verifies the intended credential exchange. Existing Playwright route mocks are insufficient.
4. **Choose one protocol:** either a narrowly scoped legacy credential flow with secure provisioning/renewal or the versioned P-256 proof-of-possession design. Do not blend identity-only and secret-key paths.
5. **Expand/migrate/contract:** implement server verification and observability first, enroll/migrate devices, shadow-verify, then authorize writes. Preserve offline queues and require idempotent full application receipts before deletion.
6. **Billing integrity:** keep playback evidence authorization and deduplication separate from raw analytics and verify no unauthorized event can enter billable reporting.

## Verification performed

- Inspected the Player request builder, Player config and Dockerfile, API controller decorators and playback handlers, global guard registration and implementation, CORS allowlist, API proxy forwarding, and current Player E2E tests.
- Confirmed the source-level two-layer auth contract mismatch.
- No tests run for this documentation-only review.
- No production request, external gateway configuration access, database operation, Supabase mutation, device action, credential access/change, or deployment was performed.

**Disposition:** potential P1 compatibility blocker requiring deployment/gateway verification. No runtime fix is authorized by this finding alone.
