# AUTH-011 / AUTH-015 runtime principal preflight

Status: operator runbook; no runtime wiring, grant, migration or deployment.

## Purpose and boundary

The management SQL connection is not proof of the deployed Prisma principal.
Connection labels, source defaults and pooler username normalization are not
authoritative. Run the catalog-only statement below using the actual configured
Prisma connection of the service being evaluated, through an existing approved
private operator diagnostic channel. Record the deployment revision, environment,
UTC time, verified target and execution channel in the restricted evidence store.
If that channel is unavailable, mark runtime principal UNVERIFIED; do not create
a public diagnostic endpoint, restart the service or substitute the dashboard SQL
editor. Never print DATABASE_URL, credentials, session tokens, process environment,
query text from pg_stat_activity or business rows.

## Read-only catalog statement

Execute the following single static SELECT on that connection. Do not use SET ROLE
to simulate the deployed role. The relation list is intentionally bounded and
does not constitute a complete grant inventory.

```sql
WITH targets(name) AS (
  VALUES ('public.auth_subject_registry'),
         ('public.payment_intent_owners'),
         ('public.users'),
         ('public.drivers'),
         ('public.advertisers'),
         ('public.idempotency_keys'),
         ('public.payment_intents'),
         ('public.financial_transactions'),
         ('public.wallets')
), principal AS (
  SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
  FROM pg_catalog.pg_roles WHERE rolname = current_user
)
SELECT current_user::text AS effective_role,
       session_user::text AS session_role,
       p.rolbypassrls AS bypass_rls,
       p.rolsuper AS superuser,
       p.rolcreaterole AS create_role,
       p.rolcreatedb AS create_database,
       t.name AS relation,
       c.oid IS NOT NULL AS present,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       CASE WHEN c.oid IS NOT NULL
            THEN pg_catalog.row_security_active(c.oid)
       END AS rls_active_for_current_role,
       pg_catalog.has_table_privilege(current_user,c.oid,'SELECT') AS can_select,
       pg_catalog.has_table_privilege(current_user,c.oid,'INSERT') AS can_insert,
       pg_catalog.has_table_privilege(current_user,c.oid,'UPDATE') AS can_update,
       pg_catalog.has_table_privilege(current_user,c.oid,'DELETE') AS can_delete,
       pg_catalog.has_table_privilege(current_user,c.oid,'TRUNCATE') AS can_truncate
FROM targets t
LEFT JOIN pg_catalog.pg_class c ON c.oid=pg_catalog.to_regclass(t.name)
CROSS JOIN principal p
ORDER BY t.name;
```

## Interpretation and acceptance

- Require exactly nine result rows, with consistent effective and session role
  across the rows. A missing relation must remain present=false with null
  privilege/row-security fields; never infer successful authorization.
- RLS enabled/forced and RLS active for this principal are distinct. BYPASSRLS
  and ownership can change the outcome. Table privilege flags alone do not
  prove that DML would succeed; constraints, triggers, schema privileges and
  RLS policies also apply.
- Capture role attributes and per-relation effective permissions privately.
  Verify ownership, inherited grants, schema privileges and actual required
  service operations before proposing a role change. No privilege escalation,
  blanket policies, SECURITY DEFINER workaround or production test writes.
- Separate deployment/migration authority from runtime authority in staging.
  Rehearse exact service reads/writes and transactions against synthetic data,
  including RLS-protected relations, denial of client roles, replay, rollback
  and revocation. Runtime must not need registry DELETE/TRUNCATE or DDL.
  Registry reads/writes require narrowly reviewed grants and policies if RLS
  is active; never solve an access failure by turning RLS off.
- Existing subject classification and payment ownership candidates remain
  separate gates. Reconcile each real subject privately using independent
  verified evidence; do not auto-bind by email, phone, claims or missing markers.
  Ambiguous subjects remain unclassified for operator review.
- At 10x, measure query count, latency and connection pressure in staging.
  This diagnostic is operator-only, not a request-path check or polling task.
- Require backup/restore and mixed-version rollback rehearsal before any
  production permission or migration change. Do not rollback by accepting
  unclassified identities.

## Evidence status

The SELECT was exercised against a management connection, including absent
relations and RLS/privilege fields. This is a query execution check, not runtime
principal certification. Record actual service execution separately. No live
grant, schema, data or Auth change is part of this runbook. No production release
authorization is implied.

Related: [subject classification](../production-readiness/AUTH-011-SUBJECT-CLASSIFICATION.md)
and [payment ownership](../security/payment-intent-ownership-expand.md).
