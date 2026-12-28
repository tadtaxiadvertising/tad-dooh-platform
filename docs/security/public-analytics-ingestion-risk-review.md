# Public analytics ingestion security review

**Review date:** 2026-12-28 UTC  
**Reviewed main commit:** `6797de15ae8ab37b7939700bfa8c2438d3582fd6`  
**Scope:** API analytics controller/service, global guards/throttling, device credential guard, telemetry playback routes, relevant offline client paths, Prisma persistence contract and regression coverage.  
**Execution boundary:** source review only. No application requests, database writes, Supabase mutations, device actions, credential changes or production deployments were performed.

## Executive assessment

The tablet analytics endpoints remain intentionally public:

- `POST /analytics/event` is decorated `@Public()`.
- `POST /analytics/batch` is decorated `@Public()`.
- Their structural validation checks non-empty device identity and event type, but does not authenticate possession of a device credential or derive the device identity from a verified principal.

The most recent change, PR #1139, mitigates one dimension of the abuse surface: the batch route now rejects more than **200 events** before per-event validation or persistence, and the service independently enforces the same ceiling. It rejects the complete request; it does not truncate or acknowledge a prefix. This is a resource bound, not authentication.

**Residual status: P2 abuse and data-quality risk.** A caller can still attribute events to a known device ID without proof of possession. Event types and optional fields are not governed by a strict allowlist/schema at this boundary. The single-event route can create a pending device record for an unknown ID and can trigger operational alert creation for selected event names.

Important financial boundary: these endpoints write `AnalyticsEvent`, not verified `PlaybackEvent`. Untrusted analytics must not be treated as proof-of-play or billable impression evidence.

## Findings

### [P2] Public analytics ingestion still permits spoofed device attribution

**Evidence**
- `AnalyticsController.ingestEvent` and `ingestBatchEvents` remain `@Public()`; they bypass the global SupabaseAuthGuard.
- The controller validates only that `deviceId` and the selected event type are non-empty strings.
- The batch accepts both a raw array and `{ events: [...] }`; neither form carries a verified device principal.
- `AnalyticsService.ingestBatchEvents` maps submitted device IDs directly into `AnalyticsEvent.createMany`. It does not bind the request to a device credential or validate that a caller owns the claimed device.
- `AnalyticsService.ingestEvent` looks up the claimed device and creates an unknown device in the initial/pending state if absent. That is not device approval, but the endpoint still accepts caller-selected identity attribution.
- The existing `DeviceTokenGuard` validates HS256 `DEVICE_AUTH` purpose, expiration, requested-device identity match and active device status when explicitly applied. It is not applied to these two public analytics routes.
- P-256 proof-of-possession/credential-grant code in telemetry is marked as candidate code; it is not evidence that the public analytics routes currently authenticate tablets.
- A repository search and source inspection do not establish the behavior of already-deployed binaries, external integrations or older tablet versions. Absence of an in-repository caller is not proof that no client depends on the current public contract.

**Impact**
- An unauthenticated caller can forge telemetry attributed to another known device.
- Device-level analytics and operational diagnostics can be polluted.
- The 200-item limit reduces per-request amplification but does not prevent repeated requests or spoofed attribution.
- This path does not itself create a verified playback record or establish a billable impression.

**Required remediation**
1. Inventory deployed tablet/player versions and external integrations before changing the public contract. Identify every caller, payload form, retry behavior and offline queue retention rule.
2. Design a versioned authenticated ingestion contract. Derive authoritative device identity from a credential or signed batch proof; reject mismatches before writes. Do not trust a body `deviceId` as the principal.
3. Plan a staged rollout: server support and observability first, compatible client rollout second, enforcement only after adoption/legacy-client retirement criteria are met. Avoid a flag-day auth requirement that strands offline queues.
4. Preserve raw-array and wrapped payload compatibility during migration where needed; keep full-batch rejection semantics and the 200 ceiling unless measured client requirements justify a reviewed change.
5. Add replay protection/idempotency appropriate to offline retries (stable event IDs or signed batch sequence/nonce with durable deduplication). A retry after an ambiguous network failure must not silently lose events or create uncontrolled duplicates.
6. Apply per-device/per-credential quotas in addition to coarse request throttling. Ensure ingress proxy configuration is correct before relying on source IP limits.
7. Add controller/e2e regressions for spoofed identity, credential mismatch, expired/replayed proof, legacy-client compatibility, oversized batches, malformed fields, retries and offline queue retention.

### [P2] Event type and payload validation are incomplete; single-event alerts are abuseable

**Evidence**
- The controller checks the presence/type of `deviceId` and event type but does not enforce a strict allowlist or validate all optional fields, timestamp ranges, coordinate ranges, or campaign/device association.
- `ingestEvent` creates alerts for `low_battery`, `sync_failed` and `storage_fail` before writing the event. There is no evidence in this route of device-authenticated origin or alert deduplication/cooldown.
- The batch path uses `createMany` and does not invoke the single-event alert side effect; it still accepts arbitrary event-type strings and maps optional fields.

**Impact**
- Repeated forged critical single events may create alert/notification load.
- Arbitrary event types and malformed optional data reduce analytics quality and can increase downstream handling complexity.

**Required remediation**
1. Validate a documented event-type allowlist and payload schema, including finite numeric coordinates/ranges, timestamp bounds and bounded string lengths.
2. Bind campaign IDs to an eligible device/campaign assignment where that relationship is part of the event contract.
3. Make critical alerts a consequence of authenticated, validated device events and add durable deduplication/cooldown so retries do not create alert storms.
4. Do not add validation that changes legacy event semantics until real client payloads and historical data have been inventoried.

### [Mitigated in PR #1139] Unbounded batch cardinality

**Evidence**
- Controller rejects `events.length > ANALYTICS_MAX_BATCH_SIZE` before per-event validation or service/database work.
- Service independently rejects batches over the same constant.
- `ANALYTICS_MAX_BATCH_SIZE = 200`.
- Tests cover raw arrays and wrapped batches, the over-limit boundary, exactly-at-limit acceptance, no service write on controller rejection, and direct service rejection.
- CI and Docker workflows for final PR head `4b7197e0b37e715099e9e77e51e12b076b14dfca` completed successfully; PR #1139 merged as `6797de15ae8ab37b7939700bfa8c2438d3582fd6`.

**Safety property**
- The complete oversized batch is rejected. No prefix is silently persisted and ACKed. Tablets must retain the queue and split/retry it.

## Existing protections and boundaries

- The global throttler remains registered as a global guard; `@Public()` bypasses authentication, not the throttler.
- The separate `DeviceTokenGuard` enforces a purpose-bound, expiring HS256 `DEVICE_AUTH` credential, same-device identity matching and active-device status on routes where it is actually applied.
- The playback route family is separate. `POST /telemetry/playback` and `POST /telemetry/playback-batch` use `X-Tablet-Key` validation and playback-specific device/video/timestamp/rate checks. Do not weaken these checks or reuse raw analytics as proof-of-play.
- The authenticated driver GPS sync route is separate from public analytics and has role/ownership checks and a bounded batch.
- Driver GPS IndexedDB/offline queue code uploads through `/fleet/track-batch`; it is not evidence that the driver PWA currently calls `/analytics/batch`.
- The public analytics single-event path and batch path have different service side effects: single-event ingestion may create a pending device and operational alert; batch ingestion performs bulk analytics persistence and does not run those per-event side effects.

## Safe implementation sequence

1. **Discovery:** obtain a versioned inventory of deployed clients, external callers and payload examples; inspect API ingress/proxy rate-limit behavior.
2. **Contract:** specify credential binding, event schema, idempotency/replay semantics, quotas and compatibility behavior.
3. **Expand:** deploy server support for authenticated/versioned ingestion without breaking the existing public contract; emit aggregate adoption/rejection metrics without logging secrets, GPS payloads or raw sensitive identifiers.
4. **Migrate:** release clients that sign/authenticate batches and retain offline events until a complete success receipt; observe adoption and retry behavior.
5. **Enforce:** only after explicit rollout criteria, require authenticated identity for the new contract and retire the legacy path in a controlled way.
6. **Contract:** remove legacy unauthenticated ingestion only after client inventory and telemetry demonstrate it is unused.

Do not make production schema changes, alter Supabase RLS/ACL, rotate credentials, deploy enforcement, or change playback/billing behavior as part of this source-level review.

## Verification and deployment boundary

- Reviewed source at main commit `6797de15ae8ab37b7939700bfa8c2438d3582fd6`.
- PR #1139 CI and Docker quality gates passed on its final head before merge.
- This review update is documentation-only; no code or runtime behavior is changed.
- No application requests, production database operations, Supabase changes, device actions or credential changes were performed.
- This is a source-level risk assessment, not proof of exploitation or proof that production is currently being abused.

**Status:** batch cardinality mitigation merged and CI-verified. Device authentication, event schema/allowlisting, alert deduplication and client compatibility migration remain unimplemented.
