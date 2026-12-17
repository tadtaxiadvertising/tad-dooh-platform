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

## Runtime identity boundary audit (2026-12-17, main d0627ded)

The #953 PostgreSQL contract and both CI workflows passed; this does not
activate the registry in production. The following audit concerns readiness
for future owner-scoped receipt access, not an observed production IDOR.

| Runtime path / evidence | Current authority | Future receipt disposition |
| --- | --- | --- |
| auth/guards/supabase-auth.guard.ts:150-179, 292-356, 385-415 | Local signature or Auth getUser; server app_metadata; bounded 10-second session cache; correlated registration checked per request | Revalidate freshly for sensitive access; cached identity alone is insufficient |
| auth/guards/supabase-auth.guard.ts:221-290; auth/legacy-driver-session.ts | Legacy advertiser uses entity ID and signed email plus DB account; legacy driver uses entity ID and signed phone plus DB account; driver path explicitly opted-in GET only | Deny both legacy formats for candidate owner receipt access; do not extend legacy read opt-in |
| auth/auth.types.ts:3-15 | user.id varies by auth path; entityId optional; supabaseSessionVerified is provenance, not proof of current authorization | Never equate auth subject with commercial entity; never infer payer from request fields |
| auth/auth.service.ts:75-116; prisma/schema.prisma Driver | Driver.authUserId unique nullable; login resolves by verified Auth user ID | Require fresh Auth subject and matching unique DB driver link; deny null/mismatch |
| auth/auth.service.ts:438-475; advertisers/advertisers.service.ts:131-170; prisma/schema.prisma Advertiser | OAuth/login resolves advertiser by email and server claims; status checks compare entity ID and email; no advertiser authUserId column | Require independently authoritative durable Auth-subject/entity link; do not treat email or claims alone as ownership |
| auth/committed-advertiser-registration.ts:15-70 | When correlation is supplied, exact COMMITTED receipt matches Auth user ID and advertiser ID; absent correlation returns without lookup | Require actual persisted valid correlation for correlated path; no automatic approval of uncorrelated legacy accounts |
| auth/guards/advertiser-account-status.guard.ts:31-61 | Current commercial status checked on private advertiser requests; default ACTIVE, explicit route exceptions | Preserve guard; do not treat commercial approval as a security revocation or ownership decision |
| auth/reconciliation-admin-identity.ts and .adapter.ts | Disabled #727 candidate, exact bearer and fresh configured anon-client verification, duplicate header denial; decoded session ID is correlation only | Reuse boundary pattern, not ADMIN role or reconciliation permission |
| payments/payment-intent.controller.ts | All seven routes ADMIN-only | Keep unchanged until independent release approval |

### Candidate decision contract (not runtime wiring)

1. Require one exact Bearer header, a previously verified Supabase principal
   (no development bypass, pairing token, anonymous user or legacy identity),
   and fresh verification using the configured Auth project, not the general
   service-role client. Compare fresh subject, role and entity with the
   previously verified context. Never use user_metadata, caller-supplied actor,
   email, phone, referral or a decoded JWT as independent authority.
2. Resolve the commercial entity from an authoritative current account link.
   Driver must match authUserId and entity ID. Advertiser must have an exact
   independently established subject/entity association; a verified committed
   onboarding receipt may supply evidence for a correlated account after its
   lifecycle and uniqueness are reviewed. Uncorrelated or ambiguous advertiser
   identities remain denied. Do not auto-create, link or backfill accounts.
3. Require current security entitlement and session validity independently of
   commercial status; a fresh getUser result or a decoded session_id alone
   does not prove immediate durable session revocation. Preserve the distinction
   between PENDIENTE_PAGO and blocked security access; do not invent a driver
   payment eligibility rule that prevents paying a subscription. Recheck
   durable entitlement under the same lock protocol as the financial operation.
4. Resolve exact owner registry and attestation under the existing transaction
   contract. Enforce type, role, entity, evidence version and revocation on
   capture, recovery and replay. Return generic denial before byte access;
   keep external Auth/network failure distinct from positive denial and fail
   closed in either case. Do not hold financial row locks during Auth network
   requests or remote object I/O.
5. ADMIN assignment remains a separate privileged action with current operator
   authority, verified source provenance and immutable audit. Owner identity
   does not imply permission to assign, review, confirm or change pricing.

### Acceptance matrix before any activation

- Both roles: valid fresh subject and exact entity link; wrong subject with
  same role, changed role/entity, spoofed body or metadata, absent principal,
  pairing/legacy/anonymous/development bypass and duplicate/malformed bearer.
- Driver: missing link, different authUserId, missing entity and status
  transitions. Advertiser: mismatched or absent correlation, invalid receipt,
  non-committed receipt, different Auth user or advertiser, ambiguous legacy
  account, suspended/deleted account and current status denial.
- Auth unavailable, expired token, revoked role/account/session after cached
  authentication, revocation during recovery, and fresh identity on replay.
  Explicitly prove the durable session revocation source; do not infer it
  from SDK success, a cache miss or token expiration alone.
- Verify no database financial mutation or object access on denied cases;
  preserve one committed result and historical commissions after revocation.
- Verify role/entity link changes, attestation correction/dispute policy,
  restricted database privileges, production schema parity, restore evidence
  and operator-reviewed #217/#627 release gates before enabling routes.

At 10x, use existing indexed account and intent lookups, a bounded Auth
request budget and explicit failure handling. Fresh verification adds latency;
measure it in isolated tests, not by increasing timeouts or accepting stale
authorization. This audit introduces no runtime code, authentication calls,
schema changes, session revocations, migrations, storage or release changes.

### Disabled financial identity adapter

The standalone FinancialOwnerIdentityAdapter is a candidate boundary, with no
Nest module registration, route, database implementation or Auth connection.
It requires exact bearer provenance, fresh non-anonymous Auth subject and
role/entity agreement, and an independent durable account/session authority
port. Driver requires a matching Auth link; advertiser requires fresh
correlation and an exact committed-link result. Missing, revoked or mismatched
authority denies access; unavailable ports fail closed. The adapter returns
identity only, not receipt ownership, payment permission or a durable grant.

The Jest cases use synthetic ports. No live session verification, committed
receipt lookup or durable session revocation source has been implemented by
this change. Before wiring, prove those ports against real contracts and
recheck authority under the financial transaction lock protocol. Existing
ADMIN-only routes, immutable EXPAND migration and production holds remain
unchanged.

### Disabled Driver financial identity link

The candidate resolveFinancialDriverLink reads the generated Prisma Driver
delegate using the unique authUserId index. It requires the returned Auth
subject and entity ID to match exactly, selects only those two columns and
distinguishes unavailable storage from an absent or incompatible link. It
does not search by phone/email, create links, or interpret commercial status
as permission. PENDIENTE_PAGO does not prevent identity resolution.

The disposable PostgreSQL rehearsal uses the real resolver and existing
identity adapter, with synthetic fresh Auth and session/access ports. It
checks same-role isolation, null links, unique constraint rejection, rollback
visibility to another client, and denial of an old entity after reassignment.
A separate access denial still overrides a valid link. The fixture changes
only synthetic accounts and preserves reservation/commit counts.

This read is not a durable grant: a later writer must revalidate the link
inside its authorization boundary. Reassignment policy, concurrent link
changes during financial writes, actual Auth/session authority, Advertiser
link provenance and production permissions remain unproven. No module
registration, route, schema, production account or release hold changes.

### Disabled Advertiser financial identity link

The candidate resolveFinancialAdvertiserLink requires an independently
reviewed unique Auth subject / advertiser / onboarding correlation association
before reading the receipt. A unique idempotency key alone does not prove
unique ownership of either account. The authority port has no default or
production implementation. The indexed receipt lookup checks the namespace,
path, method, protocol hash, unlocked COMMITTED response, bounded JSON bytes
and exact subject/entity; the original campaign must still reference the
same existing advertiser. No email lookup, account creation or link repair.

The disposable onboarding PostgreSQL fixture uses the actual receipt produced
by OnboardingService, generated Prisma, and a synthetic reviewed-link table
with unique subject, advertiser and correlation constraints. Tests exercise
missing/conflicting reviewed links, a second plausible receipt, malformed
or altered receipt, wrong campaign owner, rollback visibility and subsequent
denial through the disabled identity adapter. Fresh Auth and session/account
authority remain synthetic. The fixture registry is not a production schema
proposal or proof of historical source provenance.

The receipt has an operational expiry field; expiry is not session validity
or proof of ownership. Retention and archival must preserve independently
verified association evidence; missing receipts deny this candidate. The
current multi-read resolver is not an atomic grant and requires transaction
revalidation of authority and evidence before a financial action. No scan of
all receipts, live account lookup, migration, runtime registration, route,
production storage or release hold change is introduced.

### Disposable financial session authority

Following the independent Auth-session fixture used for #727, the payment
rehearsal adds a synthetic session authority table keyed by session UUID,
bound to an Auth subject, with a database-clock expiry and one-way audited
revocation. It is not the Supabase auth.sessions schema and establishes no
claim about the live provider's session state, expiry or logout behavior.

The new test-only path acquires a shared session row lock before account,
reservation, evidence, task and intent locks, and checks the subject/entity
link. Revocation acquires an exclusive session lock without touching financial
rows. Expiry is checked after the session lock wait, using clock_timestamp().
The two-client rehearsal exercises capture and finalization in both lock
orders, expired/missing/foreign sessions, rollback, exact revocation replay,
immutable revocation history and a different active session of the same owner.
An account-wide revocation still overrides an active session. An operation
that commits before revocation keeps its original result; replay through the
revoked session is denied, while another currently authorized session of the
same owner can replay the same binding without a new financial effect.

The adapter is exercised with the real Driver link resolver and generated
Prisma against the disposable database, but fresh Auth and session enrollment
remain synthetic. This iteration does not integrate the session fence into
all local-byte operations, demonstrate the Advertiser session composition,
lock the Driver link against concurrent reassignment, guarantee expiry after
subsequent financial lock waits, or prove immediate live-provider revocation.
Before activation, confirm actual Auth session semantics, restricted
permissions, transaction-time identity revalidation, expiry policy and
storage authorization. Existing test-only legacy helpers are not a permitted
production bypass. No migration, runtime registration, production sessions,
credentials, provider operations or release hold changes.

### Disposable transaction-time Driver identity revalidation

The session-gated payment fixture now takes a shared lock on the actual
Driver row matching the Auth subject and expected entity, after the session
lock and before the existing account/financial locks. It holds the lock
until the transaction ends. A link-changing UPDATE must serialize with
this operation; a link changed first causes denial, and an operation that
commits first retains its historical result. Four observed lock schedules
cover capture and finalization in both orders. No change to the actual
Driver reassignment service or policy is introduced.

The gated capture and finalization paths also recheck session expiry using
the database clock and the exact Driver link before returning any fresh or
replayed result inside the transaction. For new mutations this includes a
check after the INSERT/UPDATE, so denial rolls back the write. Three
additional observed wait schedules exercise expiry while waiting on evidence
for capture/finalization or on a reservation for committed replay. These
use actual elapsed database time, not an expiry rewrite or a mocked clock.
Existing committed history, intent/task/evidence snapshots and commissions
are preserved. No Auth network or object I/O occurs under these locks.

This is a bounded fixture decision at the final authorization check, not
a proof that time cannot elapse between that check and transaction commit.
The locks do not invalidate an old token across a future link ABA or
constitute an identity-generation policy. Advertiser multi-row identity
locking, live session authority, local byte access and all production
permissions remain separate unproven gates. Do not activate routes or
alter the immutable EXPAND migration on the strength of this fixture.

### Disposable Driver identity generation fence

The existing session-gated fixture now adds a monotonic bigint generation to
the disposable Driver row. A trigger increments it on every null-safe
auth_user_id change, including two changes in the same transaction. A
no-op or unrelated profile update does not advance it. Rollback restores
both the link and its generation; explicit generation changes, row identity
changes and deletion are rejected in this fixture. No production Driver
column, trigger, lifecycle policy or migration is introduced.

Each trusted synthetic enrollment creates a new session ID and captures the
current Driver ID and generation under a shared Driver lock. The session
binding is immutable even during revocation. Authority reads require the
exact subject, Driver ID, generation, expiry and revocation state. The
transaction rechecks the binding after obtaining the Driver lock and at
the final result boundary, so an ABA change while waiting cannot resurrect
the old session.

The four existing link reassignment schedules now require newly enrolled
sessions after restoring the link. Additional cases cover unchanged profile
updates, rollback visibility, explicit reset/forward tampering, deletion,
session binding tampering, and a same-transaction unlink/relink that races a
historical finalization replay. The stale session is denied for both capture
and finalization even after the original link is restored. A newly enrolled
session for the same owner can replay the committed result without changing
financial history or commissions.

The enrollment helper is synthetic and never accepts an existing session ID.
Real provider issuance and generation binding must be independently proven;
refreshing an old token must not silently re-enroll it. The fixture's
no-delete rule is not a proposed production Driver retention policy. This
does not solve Advertiser generation, live Auth authority, local byte
authorization or the interval between the final check and commit. Production
schema, route registration, existing migrations and release holds remain
unchanged.

### Disposable Advertiser multi-source identity fence

The onboarding fixture now rehearses transactional authorization against the
actual committed receipt and original campaign, with the independently
reviewed synthetic association. A trusted new synthetic session binds the
subject, advertiser, correlation, original campaign and the three monotonic
source generations. The transaction locks session, association (by stable
advertiser ID), receipt, campaign and advertiser in that order, checks the
actual resolver, and rechecks the generations before returning a result.

Fixture triggers advance generations on changes to association subject or
correlation, receipt protocol or response, and campaign advertiser ownership.
Unrelated profile updates and no-op source updates do not advance them.
Explicit generation tampering and deletion are denied in this disposable
fixture only. This is not a proposed production deletion/retention policy.

Six observed two-client wait schedules exercise same-transaction ABA on each
of the three sources, both writer-first and decision-first. Stale sessions
are denied even when all original values are restored. A new trusted
enrollment can replay an unchanged previously committed synthetic decision.
Additional cases exercise source rollback, decision rollback, inconsistent
source enrollment denial, no-op updates and tampering. The original campaign,
advertiser and receipt counts and committed receipt content are preserved.

The decision table is an isolated idempotency probe, not a payment intent,
receipt-storage writer or financial ledger. No real Auth issuance, session
expiry/revocation or account entitlement is demonstrated by this fixture.
The separate Driver session authority and financial capture/finalization
contracts must still be composed with Advertiser and checked against all
actual writer lock orders, privileged account lifecycle and production
schema/permissions before any activation. No runtime code, migration,
provider storage, production data or release hold changes.

### Disposable Advertiser financial transaction composition

The payment fixture now generates an actual committed onboarding receipt
using OnboardingService and the generated Prisma client in its disposable
database. Auth provisioning is synthetic; the same verified generation
trigger and source-lock protocol from the separate onboarding fixture are
reproduced here to exercise the existing capture/finalization helpers.
The added campaign/video DDL comes from the existing Prisma schema; the
existing idempotency migration is applied only inside the fixture.

A trusted synthetic session binds the exact subject, advertiser,
correlation, original campaign, three generations and expiry. The transaction
takes the session lock, source locks, account gate, and existing financial
locks, and rechecks the session and sources at the final result boundary.
The disabled identity adapter composes the actual Advertiser resolver with
the synthetic session/account authority. A session's binding cannot be
altered during revocation. Revocation takes only the session lock.

Four observed lock schedules cover session revocation versus capture and
finalization in both orders. Three additional writer-first ABA schedules
cover the reviewed link, receipt and campaign against committed replay.
The fixture checks expired/foreign sessions, denied replay after revocation
or generation changes, authorized replay by another compatible session,
account-wide denial, unchanged financial snapshots and zero new commissions.
All historical commitments and the original onboarding receipt are preserved.

This is still a rehearsal. Both fixtures now share the reviewed-link table,
generation triggers, authority lookup and source-lock protocol through
apps/api/scripts/financial-advertiser-authority-fixture.cjs. The helper
receives the existing isolated SQL runner and transaction client; it never
connects to an ambient database. Both callers preserve their original
session and decision/payment tests. The shared lock order remains association,
receipt, campaign, advertiser, followed by the existing resolver check.
The fixture-specific session contracts remain separate.
No real Auth issuance, production account entitlement, session-gated byte
I/O or full provider/session integration is established. The finalization
tests operate on synthetic receipt bindings, not a live storage object;
the fixture uses a separately assigned synthetic payer attestation and does
not establish payment ownership from the onboarding receipt. Expiry while
waiting on an Advertiser financial lock and the real writer lock order
remain to be verified. No schema migration, runtime registration, route,
production data, credential or release hold changes.

### Disposable session-gated receipt file access

The Driver and Advertiser financial fixtures now exercise local receipt
creation, byte observation and recovery with their existing session and
identity-generation gates. Short authorization transactions check the exact
actor, reservation, attested owner, current session, source generations and
account access before and after local I/O. No authorization or financial
row locks are held during file reads or writes. The recovery finalizer
receives the same session hooks, rather than reverting to an account-only
check. Earlier account-only fixture cases remain separate; they are not an
allowed production fallback.

For each role the common regression checks absent-session and wrong-actor
denial before any I/O, missing-file observation, revocation immediately
after an actual create-only write and during a read stream, denied subsequent
access from the revoked sessions, preservation of the exact immutable bytes,
duplicate-create rejection, rollback of finalization and authorized recovery
and replay from a different current session. Financial snapshots and
commissions remain unchanged; the file-write result and read observation are
not returned successfully after detected revocation.

The post-write barrier deliberately models revocation after bytes have
already been persisted, not cancellation of an in-flight remote upload.
A successful physical write cannot be recalled; the object remains in the
isolated directory for independently authorized recovery. No bytes are
returned to a caller by the observation helper. Pre/post checks do not
provide atomic authorization over external I/O or guarantee that a
revocation cannot occur between the check and opening the file. Provider
object/version identity, upload capability lifetime, interrupted transfer
semantics, quarantine/retention, actual session authority and private
production Storage policies remain unproven. No live Storage access,
migration, endpoint registration or release hold change is introduced.
