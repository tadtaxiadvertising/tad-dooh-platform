# Legacy Supabase RLS script risk review

**Review date:** 2026-12-28 UTC  
**Scope:** repository SQL/JavaScript setup artifacts inspected against the active-project ACL reconciliation.  
**Execution boundary:** source review only. None of these scripts was executed. No database state, grants, policies, application rows, credentials or telemetry were changed or read for this review.

## Executive assessment

Several legacy setup artifacts contain permissive row-level policies that would be unsafe if applied to a live project with the corresponding API-role grants. The active project's latest read-only catalog checks found no effective `public` schema USAGE or table DML privileges for `anon` or `authenticated` on the 24 RLS-disabled relations inspected. Therefore this review does **not** claim these source policies are currently active or that direct exposure exists.

The risk is configuration drift: a future operator can run a historical SQL file and create broad row access without the current schema/ownership model being reflected in the policy. These files need explicit archival/non-production status and must not be treated as deployable migrations.

## Findings

### [P1] Driver location policies grant unrestricted row access to authenticated users

**Evidence**
- `00_driver_locations_structure.sql` creates `driver_locations_select` for `authenticated` with `USING (true)`.
- The same file creates `driver_locations_insert` for `authenticated` with `WITH CHECK (true)`.
- `apps/api/setup-rls.js` creates a SELECT policy named `Solo admins ven ubicaciones` for `authenticated` with `USING (true)`; the policy name says “admins” but the predicate does not check an admin claim.
- `apps/api/setup-rls.js` also allows `anon` INSERT with `WITH CHECK (true)`.

**Impact if applied with matching grants**
- Any authenticated principal could read all driver-location rows and insert rows attributed to arbitrary drivers/devices.
- Anonymous clients could inject arbitrary location records.
- The policy name is not an authorization control.

**Required remediation**
- Do not execute these scripts against shared, staging or production databases.
- Replace row policies only after mapping the real auth subject, driver/device ownership binding, backend service role and ingestion path.
- Device telemetry ingestion must bind the authenticated device identity to the row; public clients must not choose an arbitrary driver/device owner.
- Preserve offline queue replay and idempotency while enforcing ownership.

### [P1] The v12 schema permits broad self-update and public driver insertion

**Evidence**
- `apps/api/v12_supabase_schema.sql` defines `drivers_insert_public` with `WITH CHECK (true)`.
- Its `drivers_update_own` policy scopes the row to `auth.uid() = id` (or ADMIN) but does not restrict columns.
- The driver row includes security- and business-sensitive fields such as `password_hash`, `subscription_paid`, `subscription_end`, `status` and `wallet_balance`.
- Its `devices_update_own` policy is row-scoped but does not restrict mutable columns.

**Impact if applied with matching grants**
- Row ownership alone does not prevent a user from changing sensitive columns on their own row when table-level UPDATE grants permit it.
- Unrestricted INSERT can allow mass assignment of fields on driver signup.
- Device self-update may permit changing operational or ownership fields, depending on grants and schema constraints.

**Required remediation**
- Replace broad UPDATE grants with column-level grants or narrow server-owned mutation functions/endpoints.
- Explicitly deny client writes to password hashes, subscription/payment state, wallet balances, operational status and device ownership.
- Signup must derive identity from the verified auth subject and whitelist user-editable fields.
- Keep wallet and payment state ledger-derived and server-owned; never authorize financial mutation via client-controlled row updates.

### [P1] Analytics policy allows anonymous ingestion and authenticated global reads

**Evidence**
- `apps/api/src/modules/supabase/migrations/fix_analytics_events_rls.sql` grants INSERT policy to `anon, authenticated` with `WITH CHECK (true)`.
- It grants SELECT to all `authenticated` with `USING (true)`.

**Impact if applied with matching grants**
- Anonymous callers can submit arbitrary event payloads, enabling telemetry pollution and storage/compute abuse.
- Any authenticated principal can read all analytics events, potentially exposing device identifiers and operational telemetry.

**Required remediation**
- Confirm whether this table and ingestion path are still used.
- If ingestion is required, authenticate/bind device identity or route writes through a rate-limited server endpoint; validate payload shape, size and allowed event types.
- Restrict reads to a trusted reporting role or tenant-scoped policy. Do not assume every authenticated user is an administrator.

### [P2] The root driver-location SQL mixes schema creation, policy setup and synthetic data seeding

**Evidence**
- `00_driver_locations_structure.sql` creates a table with UUID driver/device columns and then seeds generated location rows for every row in `drivers`.
- The active-project inventory records a different live relation shape and identifier conventions for driver/device references.

**Impact**
- Running this historical script may conflict with the live schema, introduce synthetic location records, or create misleading operational data.
- Its DDL and policy creation are not a versioned, reviewed migration sequence.

**Required remediation**
- Archive or clearly label this file as historical fixture material.
- Remove seed behavior from any production migration path.
- Use reviewed, additive migrations with explicit preconditions and rollback/reconciliation steps.

## Execution and deployment evidence

- Repository search found no direct references to `apps/api/setup-rls.js` or `00_driver_locations_structure.sql` in tracked source files.
- The architecture document references `apps/api/v12_supabase_schema.sql` and the analytics migration as schema sources; this is not proof that either file was applied to the currently connected project.
- The active project's catalog inspection found RLS disabled on 24 relations but no effective `anon` or `authenticated` schema USAGE/table DML privileges for those relations at inspection time.
- No production or staging deployment history was inspected. Absence of a repository reference is not proof that an operator never ran a script manually.

## Safe next steps

1. Inventory every historical SQL/JS setup artifact and classify it as deployable migration, local fixture, or archived reference.
2. Trace all client-side Supabase calls and backend service-role usage before designing per-table RLS.
3. Define an ownership matrix for driver, device, advertiser, campaign, finance and telemetry records.
4. Implement table-specific policies and column-level privileges in additive migrations with least-privilege integration tests.
5. Test direct PostgREST access using real `anon`, `authenticated`, service and custom roles; include negative IDOR and mass-assignment tests.
6. Verify offline replay, telemetry idempotency and ledger invariants before any rollout.

**Status:** source-level risks documented; no database changes made. Production remains NO-GO for the credential rollout and for any blanket RLS change.
