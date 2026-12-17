# Payment intent ownership — EXPAND (issue #627)

Status: deferred from runtime schema following the production startup incident. The immutable EXPAND migration remains pending; admin-only containment remains active.

## Evidence and decision

At main 27f1adb, PaymentIntent has no authoritative payer identity. Lead.type identifies a category, referrerId identifies the referrer, and lead contact fields are supplied as contact information. None proves ownership. Auth request IDs are not uniform across authentication paths; use verified role/entity identity and authoritative account records for later access checks.

A separate registry preserves existing payment scalar projections and avoids changes to historical rows. One intent has at most one owner. Exactly one real Driver or Advertiser FK is required; deletion and mutation of referenced keys are restricted. Actor identity is recorded. No automatic ownership assignment, application read/write path, or self-service enablement is included.

## Release gates

- Review migration ordering, actual physical FK column types, Supabase grants and the exact production target. Verify independent backup and restore, then run the existing recovery/migration protocol. Do not merge for automatic deployment before those gates are satisfied.
- CI tests apply the actual migration to a disposable PostgreSQL fixture; confirm real Prisma relations, unique owner, check constraints, FK restrictions and client role denial.
- Verify an admin assignment workflow against trusted evidence of payer identity, with an immutable assignment audit, same-role account isolation, role/type consistency and transaction-safe writes. The database XOR alone does not establish type consistency or authorization.
- Determine how legacy records will be reconciled. Leave all ambiguous records unbound and restricted.
- Only after successful migration and review, enable scoped status/evidence access for verified accounts. Creation remains administrative until authoritative pricing and lead ownership are separately established. Do not infer ownership from payer-supplied metadata or references.
- Do not drop financial history, reassign existing owners automatically or change refund/commission rules.

## 10x

Primary key by intent and owner indexes support bounded lookup. No new service, queue or distributed lock. Assignment is expected to be infrequent; index overhead is limited to registry entries. Monitor authorization denials and ambiguous assignments without logging sensitive payer data.


## Incident recovery compatibility

The 53-model API image failed closed against the confirmed 52-model catalog. Restore the exact pre-EXPAND schema from 27f1adb while retaining all later payment-service code, strict parity checks and production migration/release holds. No runtime consumer of the ownership delegate was found. Never drop a table or remove/edit an applied migration to achieve compatibility. The original migration stays unchanged in history; do not run the ordinary migration runner against production. The fixture runs all payment regressions before creating the ownership table and then verifies the actual pending SQL through independent PostgreSQL clients.

Production deployment is an operator-controlled recovery action, not authorized by this repository change alone. Freeze EasyPanel automatic builds, use the verified compatible candidate only after exact-SHA checks and operator review, then confirm strict parity and HTTPS readiness. The existing release hold stays BLOCKED. Reintroduce the Prisma model only after the owner-confirmed target has an independently verified restore, reviewed additive migration and confirmed physical contract. No ownership assignment or self-service activation is enabled.

## Prevent premature schema activation

The required Prisma Validation job pins the runtime schema to the exact Git blob reviewed in recovery #641. Any byte change (including additions to existing models) fails CI before Prisma validation and generation. This is deliberately conservative during recovery: even a formatting-only schema change requires review. To advance the pin, first obtain current backup/restore and verified target compatibility through the separate recovery review, then update the pin explicitly in the reviewed schema activation PR. Never change the pin merely to make CI green. This is a repository control for accidental drift, not proof of live schema parity, a signature, or a replacement for branch protection. EasyPanel auto-build settings remain operator-controlled; the runtime parity guard and production migration/release holds stay intact.

The API Dockerfile runs the same pin check before installing dependencies, including when an external orchestrator builds directly from Git without executing CI. This covers the repository's standard Dockerfile, not already-built images, alternative Dockerfiles or an intentionally changed pin. Deployment source, immutable image identity, credential separation and readiness remain operator responsibilities. The guard has no production credentials or network calls.

## Assignment and activation acceptance contract

The existing migration is immutable. The current runtime and all seven
PaymentIntentController routes remain ADMIN-only until the ownership
activation review. The route-level containment regression deliberately fails
when an endpoint is added or its required roles change; update it only as part
of a reviewed authorization change.

Required for the future assignment implementation (not implemented here):

1. Resolve the operator from a verified session; resolve the payer from an
   authoritative account and independently reviewed evidence. Client metadata,
   lead category, referral identity and payment reference are not ownership.
2. In a transaction, validate the existing intent, recognized payment type,
   matching owner type and actual entity. Require a durable evidence reference
   and actor audit. An existing identical assignment may replay; a conflicting
   owner must fail without replacing the original. The existing FK/XOR
   constraints alone do not enforce payment-type consistency.
3. Leave unknown historical intents unbound. Do not infer or backfill from
   contact data. Review counts, ambiguous cases and financial reconciliation
   before permitting any migration or assignment in production.
4. Before scoped reads or evidence submission, test missing owner, mismatched
   type, missing identity, same-role accounts A/B, revoked accounts, spoofed
   metadata, concurrent conflicting assignment and retry behavior. Creation
   remains administrative until pricing and lead ownership are authoritative.
5. Obtain target-bound backup/restore evidence, verify physical FK types and
   privileges, rehearse the migration on an isolated restored database, and
   approve the schema pin change separately. Keep #217/#627 release hold
   BLOCKED until reviewed evidence satisfies the existing release gate.

No runtime authorization, migration, data, or release manifest change is
authorized by this acceptance contract.

## Payer evidence boundary — design for review

Payment confirmation and ownership verification are independent decisions.
PaymentEvidence records a receipt submission, PaymentVerification records a
financial decision, and HumanReviewTask records review workflow. A submitter,
reviewer, referral beneficiary, contact field or confirmed payment is not a
verified payer identity. PaymentEvidence may be replaced while pending;
submittedAt identifies the reviewed row version, not immutable bytes.
Caller-supplied fileHash and metadata are not verified evidence.

Before introducing a production assignment writer, require a durable
ownership attestation with the following logical fields (not an approved
physical schema):

- Exact payment intent and verified entity (role plus authoritative entity ID).
- Trusted evidence source, stable source record/version and verification
  outcome, with provenance sufficient for a reviewer to reproduce the decision.
- Authenticated operator and verification time; independent review for
  ambiguous, disputed or exceptional matches. The operator must not infer
  ownership from a referral, receipt uploader or client assertions.
- Where a receipt is part of the evidence, bind its server-verified private
  object identity and digest to the reviewed version; a receipt digest alone
  still does not establish the payer. See payment-receipt-storage-integrity.md.
- Immutable assignment audit linked to the accepted attestation. Store only
  necessary evidence references, not raw credentials or unrestricted receipt
  URLs. Corrections/disputes require a separately reviewed process; no silent
  owner replacement.

A missing, untrusted, stale, conflicting or ambiguous attestation must deny
assignment. In a future transaction, verify that the attestation remains
valid for the exact intent and entity, serialize competing assignments and
persist the accepted evidence reference with the ownership decision. Replays
must not replace the original audit. The existing EXPAND registry has no
durable attestation reference and cannot satisfy this contract by itself.
Review a separate additive schema design only after recovery gates; do not
edit the immutable migration or activate the Prisma model prematurely.

The isolated fixture exercises the negative boundary: even a confirmed
payment with commission attribution, a matching referrer and spoofed
ownership metadata cannot grant access to an unbound payment. This is not a
test of a real evidence source or a production assignment service.

## Disposable attested receipt ownership rehearsal

After the existing registry and financial regressions, a fixture-only attestation
table records an intent, owner role/entity, reviewed synthetic source and version,
operator and verification time. Assignment of registry and attestation occurs in
one transaction under the intent lock. Identical assignment replays; differing
owner or attestation conflicts, and rollback leaves no assignment. Fixture-only
triggers deny updates/deletes of registry and attestation rows. The existing
EXPAND migration is unchanged.

The owned receipt path receives a separately supplied synthetic authenticated
principal, checks the persisted registry, attestation and payment type, and
binds the attestation ID to the reservation. Capture, finalization (including
historical replay) and local recovery check this association; fresh writes
recheck under the intent lock. Unauthorized recovery is denied before bytes are
read or written. Driver and advertiser same-role isolation, cross-role denial,
spoofed metadata, missing attestation, rollback, exact assignment replay and
conflicting assignment are rehearsed. Earlier unowned test paths remain only
for legacy fixture regressions and are denied for attested intents.

The reviewed source and principal are synthetic, not a real authentication or
payer evidence verifier. Account revocation, real source provenance, dispute or
correction workflow, privileged bypass, real provider storage and production
schema/role activation remain unresolved. No existing migration, Prisma schema
pin, runtime endpoint, credentials or release hold changes are authorized.

## Disposable account-level receipt access revocation rehearsal

The candidate adds a separate fixture access gate keyed by role and entity ID.
Missing gates and revoked accounts fail closed. The gate is deliberately not
inferred from driver operational or payment status. A one-way revocation stores
the actor, reason and timestamp; identical retries replay the original audit,
while conflicting retries, resets and deletion are rejected. No reactivation
policy is introduced.

Owned capture and finalization acquire a shared gate lock before reservation,
evidence, review and intent locks. Revocation takes an exclusive gate lock
without acquiring financial locks. If revocation wins, the operation is denied;
if a previously authorized operation wins, its result is preserved and future
access is denied. The four observed PostgreSQL lock schedules exercise capture
and finalization in both orders, with both payer roles represented. Historical
payment confirmation, commission and ownership records remain unchanged.

Local recovery checks current access before opening bytes and again after
reading; local creation also rechecks before and after writing. Revocation
mid-read suppresses the successful observation. These are bounded local tests,
not cancellation or recall of already-read bytes, atomic remote storage writes,
or revocation of previously distributed signed URLs. The fixture principal,
operator and enrollment remain synthetic; live session/account revocation,
reactivation, privileged bypass, provider behavior and production authorization
require separate evidence. No production schema, runtime, release hold or
existing migration is changed.
