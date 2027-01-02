# Payroll reference uniqueness — staged design (not authorized)

Status: LAB ONLY. Related #1184, #1169, #217, #627. No production DDL or release.
Baseline: 5931d7b687a22c1d52c1e77eee560da08d5fd532.

## Evidence and decision

- PayrollPayment.referenceNum is nullable and not unique in the modeled schema.
- FinancialTransaction.reference is unique. Canonical evidence requires exactly
  one payroll per non-null reference, and rejects missing or ambiguous evidence.
- New settlements use a full UUIDv4 (#1186). Legacy references remain unchanged.
- #1185 verified ordinary unique-index construction and financial rollback in
  disposable PostgreSQL, not on a production restore.
- Historical incident: SQLSTATE 25001 when concurrent index construction ran
  inside a transaction (docs/incidents/2026-11-07-prisma-production-schema-drift.md).
- The manual migration runner intentionally refuses the affected production
  project. Do not change the freeze, migration history, or release manifest.

Decision: evaluate a nullable, unconditional unique B-tree on the exact
reference column, using the database's existing equality/collation semantics.
Do not normalize or reuse historical references. Multiple NULLs are required.
Do not change schema.prisma yet; reconcile the eventual Prisma index name and
schema representation in a separate reviewed migration PR.

## Gates (all mandatory before any production change)

1. Independently verify encrypted backup and isolated restoration; complete
   #217/#627 recovery signoff, including authoritative runtime target and
   migration/schema parity. Never bypass the existing freeze.
2. On an approved restored copy, run the aggregate preflight in
   apps/api/scripts/fixtures/payroll-reference-preflight.sql in a read-only
   session. Capture counts only in shared evidence, not reference values,
   customer identifiers, connection strings, or raw database errors. Verify
   actual table/column types, collation, existing index definitions, dependencies,
   and all reference writers (including external SQL and synthetic seed tooling).
3. Reconcile duplicates and missing/blank paid references under authorized
   finance review. Preserve original evidence and audit trail. No automatic
   deletion, reassignment, normalization, or fabricated ledger rows. Until
   resolved, block the uniqueness rollout.
4. Rehearse on restored staging data. Compare a normal transactional index
   build (write blocking) against concurrent construction (two scans, waits,
   higher operational complexity). Choose based on measured lock duration,
   workload and available disk. Test at representative and 10x volumes, record
   query plans, latency, lock waits, index build time and rollback evidence.
5. If concurrent construction is chosen, use an explicitly reviewed migration
   execution path on a direct/session connection, outside a transaction block.
   Test actual Prisma runner behavior and migration bookkeeping on restored
   staging. A psql fixture is not proof of Prisma migrate deploy behavior.
   Do not modify already applied migrations or mark failed migrations applied.
   No IF NOT EXISTS as a success criterion. Single authorized migration actor;
   no competing DDL. Agree on maintenance window, timeout budget and abort
   thresholds before starting.
6. Verify the exact index belongs to the intended relation and namespace, is
   unique, valid, ready and live, with the expected column/order/collation,
   no predicate/expression, and NULLs distinct. Require zero duplicate groups,
   matching row counts and ledger/wallet integrity checks. Validate Prisma
   parity and test old and new clients, conflict rollback, read-only replay,
   and offline/device smoke tests before release.

## Failure and recovery

Concurrent index construction can fail and leave a catalog entry that is
invalid, and in some phases still enforces uniqueness. A same-name
IF NOT EXISTS invocation is not evidence of successful construction.
Consult PostgreSQL 16 documentation:
https://www.postgresql.org/docs/16/sql-createindex.html
https://www.postgresql.org/docs/16/sql-dropindex.html

- Stop the rollout and preserve sanitized SQLSTATE, build phase, catalog
  flags, index definition, dependency checks and aggregate counts. Confirm
  no active index build before any recovery.
- If the exact new candidate index is invalid, do not assume it is harmless.
  A separately reviewed recovery may drop only that identified invalid
  index outside a transaction, after checking dependencies and write impact.
  Never drop a valid pre-existing financial constraint or use CASCADE.
- Re-run preflight on the approved restored copy, reconcile the cause,
  then rehearse the corrected build. If migration metadata is inconsistent,
  follow the separately reviewed incident recovery process, not a blind
  migrate resolve or retry loop.
- If the index is already valid, preserve it. Stop on an unexpected
  definition; reconcile actual schema and migration history before proceeding.
  Roll forward where possible; do not discard financially meaningful records.

## Lab evidence

finance-payroll-prisma.cjs uses a fresh network-disabled Docker PostgreSQL 16
container and socket identity check, not an external DATABASE_URL.
The new test exercises transaction-block refusal, invalid concurrent index
left by synthetic duplicates, same-name IF NOT EXISTS no-op, removal of the
exact invalid lab index, successful concurrent construction and enforcement
after removal of the ordinary lab index. Existing financial rollback and
reference compatibility assertions remain active.

Acceptance marker: TAD_PAYROLL_REFERENCE_CONCURRENT_INDEX_RECOVERY_LAB_PASS.
New CI results pending at authoring. No production counts, live index builds,
actual runner migration rehearsal, 10x benchmark, or release authorization
are established by this design.
