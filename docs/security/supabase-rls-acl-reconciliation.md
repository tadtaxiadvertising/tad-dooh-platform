# Supabase RLS / ACL reconciliation addendum

**Inspection date:** 2026-12-28 UTC  
**Environment:** connected active project `tadtaxiadvertising's Project` only. The inactive project named `tadprod` was not restored or queried.

This addendum refines the initial table-inventory advisory recorded in [the live schema inventory](./supabase-device-security-schema-inventory.md).

## Confirmed facts

- 24 relations in `public` have PostgreSQL row-level security disabled.
- For all 24 relations, effective `anon` and `authenticated` privileges were checked with PostgreSQL's `has_table_privilege` for SELECT, INSERT, UPDATE and DELETE. All returned false.
- `has_schema_privilege` also returned false for both `anon` and `authenticated` on schema `public`.
- The `public` schema has no explicit ACL entry in `pg_namespace.nspacl`; PostgreSQL defaults therefore apply, and the effective checks above are authoritative for the checked roles at inspection time.
- The `graphql_public` schema grants USAGE to `anon` and `authenticated`, but the listed device, driver, playback and financial relations are in `public`, not `graphql_public`.
- No default ACL entries for `public` were returned by the catalog query.
- No matching public-schema security-definer functions or TAD credential/authority functions were returned by the targeted catalog query.

## Corrected exposure assessment

The original Supabase table-inventory advisory described the 24 RLS-disabled tables as fully exposed to `anon` and `authenticated`. The database catalog checks do **not** support that exposure claim for the roles and relations inspected: neither schema USAGE nor effective table DML privileges were present.

Accordingly:
- RLS-disabled status is confirmed.
- Direct PostgREST access by `anon` or `authenticated` to these `public` relations is **not demonstrated** by current ACLs.
- No claim of anonymous data exfiltration or direct API exposure should be made from the advisory alone.
- This is not a complete proof of API isolation. It does not inspect every gateway configuration, custom API role, alternate connection path, owner/service credential, SQL function reachable in another schema, or future grant.
- The advisory/catalog discrepancy remains open for configuration review and periodic regression checks.

## Risk and remediation

RLS-disabled tables have no row-level policy boundary. The current lack of schema/table grants limits exposure through the checked API roles, but a later grant or schema privilege could expose every row unless RLS and policies are in place.

Do not apply a blanket RLS enablement. First map backend access paths, role usage, ownership and write semantics; then introduce table-specific policies and service-role access with integration tests. Financial tables must preserve ledger invariants and offline/device paths must preserve local queue semantics.

## Verification boundary

All queries were read-only catalog/privilege checks. No application rows, credentials, tokens, PII, financial data or device telemetry were selected. No grants, policies, RLS flags, migrations or project state were changed.

**Status:** corrected exposure assessment documented; production remains NO-GO pending production-environment inspection and end-to-end security verification.
