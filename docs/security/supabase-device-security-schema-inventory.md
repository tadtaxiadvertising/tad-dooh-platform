# Supabase live schema inventory — device and security boundary

**Inspection date:** 2026-12-28 UTC  
**Scope:** read-only metadata inspection of the connected, active Supabase project named `tadtaxiadvertising's Project`.  
**Important environment boundary:** the separately named `tadprod` Supabase project was reported as `INACTIVE`; it was not restored, queried, or modified. This document does not claim to describe production.

## Method and safety

- Used Supabase project metadata, table/migration/extension listings, and read-only PostgreSQL catalog queries.
- Did not select application rows, credentials, tokens, PII, financial records, or device telemetry.
- Did not execute DDL/DML, change grants/policies, restore a project, or apply migrations.
- No secrets, project URLs, user identifiers, or row contents are recorded here.

## Environment snapshot

- Database engine: PostgreSQL 17.
- Project status during inspection: `ACTIVE_HEALTHY`.
- Public schema tables enumerated: 56.
- Supabase migration history returned: 8 entries, latest listed version `20260909180552` (`add_missing_rls_policies`).
- This is the Supabase migration history, not a complete inventory of Prisma migrations.

## Device / playback schema observed

| Relation | RLS | Relevant structure |
|---|---:|---|
| `public.devices` | disabled | UUID primary key; unique text `device_id`; driver reference; status/connectivity/playback/sync metadata; legacy `auth_token` column exists |
| `public.drivers` | disabled | text primary key; optional device reference; status/onboarding fields; legacy sensitive fields exist |
| `public.driver_locations` | disabled | UUID primary key; device/driver references; coordinates, timestamp, telemetry attributes |
| `public.telemetry` | disabled | UUID primary key; driver reference; coordinates, speed, battery, network and timestamp |
| `public.playback_events` | disabled | UUID primary key; device identifier, event type, media identifier, coordinates, timestamp and verification flag |
| `public.device_campaigns` | disabled | composite device/campaign primary key; assignment timestamp and UUID reference |
| `public.device_commands` | enabled | text primary key; device UUID reference; command/status/result/expiry fields |
| `public.device_heartbeats` | enabled | text primary key; device identifier; battery/storage/timestamp fields |

Observed foreign keys include device relationships from commands, heartbeats, driver records and campaign assignments. Several device and driver relationships are maintained by database triggers (`tad217_*`) on devices, drivers, driver_locations, telemetry and device_campaigns.

## PoP / credential-authority inventory

No live relation or application function matching the following production concepts was found in the inspected non-system schemas:

- device credential authority / authority lifecycle
- current signed device-key binding
- PoP credential challenge / grant
- durable credential issuance / retry record
- device credential revocation

The only similarly named authentication objects found were Supabase Auth's own WebAuthn/MFA challenge and credential relations. They are not evidence of TAD device PoP support.

This confirms that the fixture-only PoP work in the repository has not been represented as a live production schema in the inspected active project. It does **not** establish what exists in the inactive `tadprod` project.

## RLS and effective grants — important nuance

The Supabase table inventory emitted a critical advisory stating that 24 `public` tables with RLS disabled were fully exposed to `anon` and `authenticated`.

A separate read-only PostgreSQL privilege check then evaluated effective SELECT/INSERT/UPDATE/DELETE privileges for both roles on every one of those 24 tables. All returned `false`. The Supabase `get_issues(type=security,severity=critical)` call returned no findings and reported its security check as complete.

Therefore:
- **Confirmed:** RLS is disabled on 24 public tables.
- **Not confirmed by the effective privilege check:** direct table access for `anon` or `authenticated` on those relations.
- The table-list advisory and privilege query disagree. Treat this as a security configuration discrepancy to resolve with a full ACL/grant and API exposure review; do not claim public anonymous access is proven.
- RLS-disabled tables still lack database-level row isolation if a role with table privileges reaches them. This is especially material for device, driver, location, playback, wallet, payroll and invoice data.
- No blanket `ENABLE ROW LEVEL SECURITY` change is proposed here. RLS must be enabled together with reviewed least-privilege policies and compatibility tests for backend service paths.

The 24 relations reported with RLS disabled were:

`_prisma_migrations`, `advertisers`, `campaign_expirations`, `campaign_intents`, `campaigns`, `device_campaigns`, `devices`, `driver_locations`, `drivers`, `financial_transactions`, `human_review_tasks`, `invoices`, `media`, `media_assets`, `media_campaign`, `payroll_payments`, `playback_events`, `playlist_items`, `rate_limit_windows`, `social_interaction_logs`, `social_post_drafts`, `subscriptions`, `telemetry`, `wallets`.

## Engineering implications / next safe steps

1. Identify the actual owner and intended environment of the active project before treating it as staging or production.
2. Obtain an authorized read-only inspection of the inactive `tadprod` environment when it is available; do not restore it without an explicit operational decision.
3. Reconcile effective ACLs, PUBLIC grants, role membership, exposed schemas, Data API configuration, and API gateway exposure for the 24 RLS-disabled relations.
4. Design table-specific RLS policies and service-role access from actual backend access paths; test read/write paths before any RLS rollout.
5. For device PoP, design new durable authority/key/challenge/issuance/revocation relations using expand-migrate-contract. Keep the legacy HS256 device path isolated until a verified canary and explicit protocol selection exist.
6. Preserve offline queues and playback continuity; expiry or renewal failure must never delete or acknowledge local evidence.

**Status:** schema evidence captured; no Supabase changes made. Production readiness remains **NO-GO** pending environment identity, RLS/ACL reconciliation, production schema inspection, and end-to-end auth/offline verification.
