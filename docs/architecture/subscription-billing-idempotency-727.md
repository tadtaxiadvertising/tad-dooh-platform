# Subscription billing idempotency — proposed contract (#727)

Status: design for review, not executable migration or deployment authorization.
Baseline: main edb992193bb6d1037e074e9565395cdbccfffe4a; reproduction in #727 comment 7721158009.

## Current evidence

- `advertiser-billing.service.ts` 38–87 selects ACTIVE subscriptions due now; 97–220 creates an invoice before PDF, email and date advancement; 453–460 manually bills without status/due-period checks.
- `finance.controller.ts` 41–42 restricts finance to ADMIN; 579–598 accepts only subscription ID, does not use the existing HTTP IdempotencyInterceptor, and maps errors to 500. Proforma uses the interceptor separately.
- `bi.scheduler.ts` 155–186 runs on day 1 at 02:30 America/Santo_Domingo.
- Prisma Invoice has no subscription/period identity. Existing Invoice.pdfUrl is overloaded; #726 public upload containment must remain intact.
- Existing DB-backed HTTP idempotency interceptor scopes by actor, method, path and client key. It protects request replay but not different admins or CRON, and unknown-outcome locks require reconciliation.
- Code search found no in-repository frontend caller of the exact manual route; external clients and other call patterns remain unverified. Existing projection tests mock processing and do not establish real billing concurrency.

## Proposed contract (business approval required before behavior change)

1. Financial identity = subscription ID + exact persisted nextBillingDate instant for the intended cycle (canonical UTC ISO timestamp, precision matching DB). Never derive identity from issueDate, server-local month, or request time. Scheduled runner passes the snapshot's explicit period. New manual requests must specify expected period and a stable Idempotency-Key, with payload fingerprint. Different keys or actors cannot bypass financial uniqueness. Return invoice ID, period, and current delivery status; distinguish already-issued from newly-issued. Replay of an old period can return its existing invoice, never implicitly bill a later cycle.
2. Normal manual billing is proposed as due-only and ACTIVE-only, like CRON. Reject future, stale-unissued or cancelled periods without writes. Intentional advance billing needs an explicitly approved distinct contract; do not silently remove an existing commercial capability. Preserve ADMIN guard and use typed validation/errors (400 invalid, 404 missing, 409 conflict). Define old-client migration before enforcing new mandatory fields. A missing period must not silently default to a new period on retry.
3. Preserve current billing amount semantics, status, tax, issue/due dates and historical invoices. Changing rate precision or month-anchor policy is a separate business decision. Capture immutable invoice line inputs for regenerated PDF; use authorized tenant contact, do not disclose customer PII in logs.
4. Existing local month arithmetic may depend on runtime timezone and loses the original month-end anchor after February. For identity use the persisted instant; propose an explicit timezone-stable month increment with clamping, preserving intended current day-of-month semantics. Confirm scheduling timezone, calendar anchor and stored precision before implementing. Synthetic UTC prototype tested Jan 31 2026 -> Feb 28; Jan 31 2028 -> Feb 29; Dec 31 -> Jan 31; Feb 28 -> Mar 28 (no anchor restoration). 2026-12-01T02:30Z is Nov 30 22:30 AST, illustrating why issue month is not cycle identity. These are prototype checks, not production code tests.

## EXPAND proposal (not runnable SQL)

Add nullable subscription identity (UUID) and billing period (DateTime, same precision as nextBillingDate) to Invoice, with named composite unique constraint on subscription + period and paired-null check (both absent or both present). Historical/proforma/manual non-subscription invoices stay NULL. Add relational integrity against subscription/advertiser ownership after checking actual schema, deletion behavior and migration history; do not introduce destructive cascades. If compatibility requires a separate linked billing record, preserve the same DB uniqueness and immutable ownership invariants. No inferred historical backfill from advertiser/date alone.

Add durable per-invoice delivery state (separate 1:1 record or fields), immutable snapshot inputs, attempt count, next attempt time, lease/claim identity and safe last error category. Prefer a DB-backed worker in existing API, bounded batches and indexed due work; no new queue infrastructure. For invoice generation/storage keep #726 containment; private download implementation is separate. Minimize retained recipient information, redact raw errors and signed URLs.

DDL review: compare actual production catalog via authorized read-only inspection and Prisma migration history, verify lock/index creation impact, constraints, RLS and grants; reproduce on isolated PostgreSQL before proposing application. Do not run migration here. Nullable additions and unique index preserve legacy records; older versions still can create unkeyed subscription invoices, so a mixed-version billing rollout is unsafe unless writes are fenced. Pause/fence all billing writers during an approved cutover, reconcile ambiguous already-issued periods, and never drop keys or reverse schema with live writes. Rollback disables new billing writers while retaining durable identity and delivery state.

## Transaction contract

- Within a short DB transaction look up any existing invoice for exact key. If found, return/reuse it with ownership checked; no new financial effects.
- For a new key, conditionally claim/advance the subscription using ID, ACTIVE status and expected nextBillingDate; require affected count = 1. Use row locking or conditional update, reread authoritative terms under lock. Create invoice and its pending delivery state in the same transaction; any failure rolls back the entire operation. No PDF, Storage or SMTP inside transaction.
- On stale snapshot or unique conflict, read committed existing key in a fresh transaction; return it only if ownership/key match, otherwise reject/reconcile. Distinguish unique target from unrelated database errors. Preserve one-cycle advancement; do not automatically bill all missed cycles.
- Worker claims pending delivery with finite lease, performs external I/O outside transaction, conditionally records outcome. Handle both thrown errors and success:false, track retry exhaustion/reconciliation, and handle provider ambiguity explicitly. SMTP cannot guarantee exactly-once delivery: avoid duplicate invoice creation, and do not promise duplicate-free mail after unknown outcome. A mock email success is not proof of actual delivery.

## Verification and rollout gates

Isolated PostgreSQL tests: two concurrent transactions same key (including distinct actors and CRON), same key across retry after commit, rollback at invoice/advance/delivery write, stale period without invoice, missing/cancelled/future period, old-period replay after new period, cross-advertiser access, historical NULL/proforma compatibility, same subscription different intended periods, different subscriptions same date, exact amounts. Worker tests: PDF failure, email throw and success:false, lease race and expiry, restart after commit, ambiguous SMTP acceptance, bounded retry, no public invoice Storage call. API tests: ADMIN only, malformed period/key, changed fingerprint, response compatibility, replay and proper error mapping. Calendar tests: leap year, month end, AST/UTC boundary and runner timezone independence after calendar policy approval.

10x: use bounded due subscription scanning (stable ordering + pagination) and delivery batches; inspect index plans and lock duration on representative synthetic volume. No changes to player/driver offline paths or payment ledger. Metrics: created/replayed/conflict/failed counts, pending age, delivery attempts, reconciliation signals. No secret, raw PII, signed URL or invoice contents in telemetry.

Implementation split: (1) review business contract and inventory consumers; (2) additive schema + isolated Postgres migration/constraint tests; (3) transaction + API and CRON compatibility; (4) durable delivery and failure tests; (5) approved controlled cutover, with #244/#890 release hold and #726 historical privacy assessment. No production access, credential operation, deployment or merge authorized by this design. PostgreSQL/Docker are unavailable in the current local environment; actual integration tests still pending.
