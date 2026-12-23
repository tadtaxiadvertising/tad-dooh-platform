# AUTH-001/002 — Proposed recoverable driver registration contract

Status: design candidate; no runtime route, migration, provider configuration or production mutation. Current source baseline 3129cd073fa4895b380cf3bcb3a80ed441edcce0. Dependencies: #1024, #1025, #1027. Commercial release remains NO-GO.

## Evidence

- The existing driver signup/login characterization (run 51269132749) proves the legacy session boundary in synthetic CI.
- The isolated phone-session candidate (run 51270063418) passed 64 tests including existing login/guard regressions. This does not certify real Auth.
- AUTH-001 run 51271851609 passed TypeScript but failed before its database contracts due to duplicate lexical declaration of identity in the harness. Commit e467096 fixes the declaration, adds syntax preflight, and fixes a same-subject race between lookup and compatibility probe. It adds a deterministic interleaving contract. Run 51373473562 is the new verification gate.
- Existing advertiser registration uses an isolated single-use namespace and server-owned correlation in app_metadata; its reconciliation explicitly does not treat a correlation or an aged lock as authorization. Reuse that safety principle, not the advertiser role or receipt.
- Driver.phone and Driver.authUserId unique keys are exact-value constraints, not canonical phone constraints. Current candidate is unregistered and cannot be enabled while other writers bypass canonical uniqueness.

## Decision and scope

Use Supabase Auth as identity authority; the durable Driver.authUserId link is the business identity. Keep the existing driver primary key, relationships, legacy credentials, offline state and financial records intact. Do not mint local substitutes for verified Supabase sessions. Do not use user_metadata for authorization.

Separate an initial registration attempt from the permanent identity link. The existing IdempotencyKey model is a possible short-lived attempt store, not automatically an acceptable durable provisioning ledger: verify cleanup, retention, namespace isolation, database privileges, and behavior on unknown outcome before choosing it. If its lifecycle is incompatible, propose a minimal dedicated table using a reviewed expand migration. Do not add a new service or queue by default.

Do not store plaintext passwords, OTPs, refresh/access tokens, or raw request bodies in the reservation. A public attempt identifier or correlation is never an authentication credential; no unauthenticated endpoint may replay a receipt. Do not publish real identifiers or provider logs.

## Proposed state transition contract

| Phase | Durable evidence / authority | Safe recovery |
|---|---|---|
| RESERVED | Single server-owned attempt, namespace and immutable request binding; no role | Reuse only under the same authenticated or separately verified attempt context; public duplicate attempts return a generic result |
| AUTH_OUTCOME_UNKNOWN | A provider call was attempted; no authoritative response | Do not repeat admin create blindly, unlock by age, attach by phone, or delete. Privileged reconciliation checks exact server-issued correlation |
| AUTH_CREATED | Exact Auth subject and server-owned unique correlation; neutral authorization | Do not grant DRIVER yet; verify the provider's actual phone confirmation |
| PHONE_VERIFIED | Fresh non-anonymous provider-verified session with matching subject, phone and confirmation | Retry with fresh proof; never accept a caller assertion or auto-confirmed number |
| DRIVER_LINKED | Transactionally committed driver link for the exact subject and canonical phone, with preserved business input | On lost acknowledgement read the same durable link; reject another subject or incompatible legacy row |
| CLAIMS_PENDING | Link is committed; metadata activation not confirmed | Re-read current link and provider identity before idempotent server-owned role activation; no reassignment |
| SESSION_READY | Fresh provider verification plus current durable link and correct role/entity claims | Refresh/re-authenticate; never return stale or pre-activation tokens |

The state names are logical design states, not existing database enums. Unknown outcomes are first-class; elapsed time is not proof of rollback. Store a unique attempt correlation rather than a constant marker as the eventual authorization context. The current finalizer's neutral constant marker is only a fixture prerequisite, insufficient alone to enable a public route. Confirm no route can bypass committed-link validation. A neutral Auth account must not access protected business resources even if the provider issues a session.

## Implementation sequence

1. Prove all eight current PostgreSQL contracts, login/guard regressions and exact-head CI; do not integrate failing or unreviewed candidates.
2. Confirm hosted/staging Auth phone provider, SMS verification, signup/rate limits, non-anonymous session behavior, recovery and revocation through authorized configuration inspection. Do not expose secrets or send real SMS from CI.
3. Inventory every driver create/update path (public signup, administrator, simulator, import/seed, jobs). Reconcile existing variants using aggregate-only diagnostics and reviewed ownership. Design an indexed canonical value with uniqueness across every writer; preserve originals, expand/backfill/validate before enforcement. Unsupported formats require reviewed treatment; never guess ownership.
4. Implement reservation protocol and provider boundary with synthetic fault-injection tests. Explicitly reconcile Auth creation acknowledgement loss and provider conflicts; never auto-attach an existing user because phone/email matches.
5. Finalize profile and durable receipt in a single database transaction. Preserve validated driver form/vehicle fields, reject mass assignment and changed retry payloads; current isolated candidate only accepts name and verified phone, so it is not a complete registration replacement.
6. Activate only the matching driver's role after committed-link verification. Handle lost activation acknowledgement and session refresh; separate current entitlement and ownership checks for each sensitive action, including bank details and payments.
7. Integrate web/Flutter under an explicit staging gate, retaining legacy hub read behavior until a safe migration path is verified. Treat existing account recovery as a separate reviewed workflow requiring proof of both account ownership and intended Auth linkage.
8. Run real provider E2E in isolated staging, rollback rehearsal, abuse/rate-limit tests, cross-role regressions, and 10x query plans. No automatic production enablement.

## Required additional contracts

- Duplicate/changed registration payload never creates or reassigns an identity.
- Two concurrent reservation attempts, Auth create response loss, DB write failure and DB commit response loss preserve the same subject and business row.
- Provider verification, reservation marker/correlation, confirmed phone and durable link must agree; missing or ambiguous evidence denies access.
- Auth/DB/claims activation outages never report complete registration or issue unauthorized sessions.
- Claims activation replay and refresh cannot grant a different role or entity; revoked/blocked accounts and cross-account writes are denied.
- No legacy phone variant bypass, no destructive recovery, no financial or device side effects.
- Vehicle/profile fields survive interruption and retries; no raw passwords or session data in persistence/logging.
- Real SMS provider, actual signup/confirmation, browser and Flutter journeys, support recovery and rollback remain mandatory before release.

No database or provider settings changed. This design deliberately does not certify the reservation store, the real SMS provider or the deployed platform.
