# AUTH-011 prerequisite — durable subject classification

Status: architecture decision proposed for review; no schema migration, provider
mutation, authorization cutover or public route is included.

## Evidence and problem

AUTH-010 requires a committed activation receipt for every Supabase DRIVER
session, including when both registration markers disappear. That does not
prevent an identity with erased metadata from entering a generic ADMIN or
ADVERTISER role-resolution path. Generic password login, OAuth (including
automatic advertiser profile creation), bootstrap sync and admin confirmation
are existing metadata writers. Admin and advertiser business models use unique
email, but do not have an explicit authUserId field; the Driver model does.

The read-only production audit identified existing Auth roles without matching
business-table population. Do not guess which identities are authorized, create
replacement profiles, revoke existing sessions, or infer subject ownership from
email/phone alone. Individual reconciliation must be performed privately by an
authorized operator before enforcing a new global admission rule.

## Options and decision

1. Use only app_metadata or an absent marker: rejected, mutable provider state
   is not durable classification evidence.
2. Reuse temporary registration/idempotency receipts for global identity
   classification: rejected as the permanent authority. A subject-indexed
   tombstone would require separate retention and integrity guarantees anyway.
   Keep idempotency_keys for attempt/reconciliation state.
3. Introduce a minimal, additive subject registry with explicit verified
   classification and business linkage: preferred. Absence is unclassified,
   never proof of grandfathering or authority. This closes the otherwise
   unavoidable interval after provider creation with unknown acknowledgement
   and before the backend records the subject, without assuming an atomic
   cross-system transaction or Auth trigger semantics.

No new microservice, queue, cache, or event bus is justified. The registry is
an indexed business-side authorization contract, not a second password store.

## Data contract (proposal, not migration)

- Primary key: exact Supabase Auth UUID (subject).
- Immutable origin: DRIVER_REGISTRATION, or explicitly reconciled/approved
  ADMIN or ADVERTISER identity. Never change DRIVER_REGISTRATION into another
  role merely because email or provider metadata changed.
- Unique non-null registration correlation for driver registrations. No raw
  password, OTP, bearer token, personal profile or duplicate phone/email.
- Business entity ID: nullable before link; set once through verified
  ownership/transaction, not inferred from supplied entity ID.
- Auditable status: PENDING, BOUND, REVOKED (names provisional). Status is not a
  substitute for the current business record, SESSION_READY receipt, provider
  proof and per-operation ownership.
- Retain revoked classifications as tombstones. No expiry cascade or automated
  deletion. A new UUID is a new identity, not an automatic migration of rights.
- Explicitly deny client/table grants to anon/authenticated; enable RLS.
  Backend-only access according to verified effective application role.
  No SECURITY DEFINER shortcut or privilege grant to fix a failed query.

A future migration must follow EXPAND -> MIGRATE -> CONTRACT. Review exact
types, deployment ownership, current Prisma role, existing registration
receipts and actual Auth subjects; backfill only individually verified links
and quarantine conflicts for operator review. Do not enforce a global change
until all legitimate existing sessions can be reconciled and staging rollback
is rehearsed. Do not roll back by accepting unclassified roles.

## Required flow and boundaries

Provider creation/recovery establishes exact fresh subject and correlation;
record classification and AUTH_CREATED evidence in one business transaction.
Unknown provider result remains unclassified and cannot authorize a new
commercial role. For existing identities or new OAuth advertiser registration,
an independent, explicitly authorized enrollment/approval path is needed; a
generic login or mutable email is not proof of enrollment. This is a product
workflow change requiring compatibility review.

At driver finalization, require the same subject and correlation; bind the
registry, Driver.authUserId and DRIVER_LINKED receipt atomically. Never
reclassify or overwrite a different link. All role writers, including
maintenance and external administrator workflows, must reject incompatible
origin or unknown classification. Admission for business roles must validate
the registry even when both provider markers are missing. Use a provider
verified subject, never user_metadata or a user-supplied identifier.

AUTH-011 release may proceed only once this rule is enforced and tested:
verify current linked driver and staged receipt; claim release durably;
update permanent provider activation correlation and remove pending marker
only via a reviewed, recoverable protocol; independently verify metadata,
current link and receipt; commit SESSION_READY. Until the exact receipt is
committed, sessions must be denied. Unknown outcomes stay denied. Real
provider metadata merge/delete semantics and session revocation are staging
gates. No blind retry of an ambiguous administrative mutation.

## Acceptance and 10x impact

- Unclassified subject with missing metadata is denied, including generic
  OAuth auto-create and maintenance role inference.
- Driver-classified subject cannot become ADMIN/ADVERTISER after markers
  disappear, even when an email match exists.
- Exact replay and concurrent classification converge on the same record;
  different correlation, origin or entity is rejected.
- Inject failures between registry write, Auth receipt and Driver link;
  business transactions must roll back together. Unknown provider outcomes
  remain denied and recover only from verified subject evidence.
- Deleted/revoked/relinked subjects cannot reuse previous business rights.
- Existing legitimate admin and advertiser access reconciled before cutover;
  legacy hub reads remain restricted, and financial/tenant checks unchanged.
- Real staged phone registration, session refresh, revocation, RLS/RPC/Storage
  and web/Flutter onboarding pass; no plaintext secrets in logs or registry.

At 10x use one indexed UUID lookup and unique correlation lookup; measure
P95/P99, query count, provider rate limits, database outages and connection
pressure. Avoid cache-based authorization until bounded revocation semantics
are defined. Fail closed on dependency errors, retain observability with
non-sensitive reason codes, and verify that offline device playback remains
independent of interactive identity enrollment.

This document is a design prerequisite, not a declaration that AUTH-011 is
implemented or commercially ready.
