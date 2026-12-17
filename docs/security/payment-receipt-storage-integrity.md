# Payment receipt storage integrity: next-stage design

Status: design only; no bucket, policy, data migration or external network request is authorized by this document.

## Evidence

PaymentIntentController accepts a URL and optional file descriptors; PaymentEvidenceService does not retrieve or authenticate bytes. The current version contract identifies a database row version, not file content. A replacement previously retained omitted descriptor values because Prisma skips undefined; this candidate clears those values explicitly and tests the real database result. Current media upload flow uses a public advertising bucket, not an appropriate location for private receipts.

## Required design before enabling verified-byte claims

- Dedicated private receipt storage with server-generated non-reusable object keys and strict size/type limits. Do not store financial receipts in the public advertising bucket.
- Authorize the uploader and associated payment; validate actual file bytes using bounded server-side reads of the known storage object, not arbitrary user URLs. Compute SHA-256 server-side; never trust caller-provided fileHash as verification. Prevent overwrites and enforce private read access. Do not introduce arbitrary outbound URL fetches.
- Bind immutable object identity and verified digest to the exact evidence version. Keep original bytes/audit history subject to retention requirements; do not silently overwrite or delete receipts.
- Review through short-lived authorized download links (or controlled API streaming); check identity, version and file content before allowing approval. Do not log signed links or sensitive metadata.
- Prove cross-account denial, wrong bucket/path denial, oversized/invalid files, overwrite attempts, mismatched bytes, stale reviews, retries and rollback using isolated fixtures. Existing unverified records require explicit reconciliation, not synthetic hashes or automatic approval.
- No production provisioning until #217/#627 recovery and authorized deployment gates are satisfied.

At 10x, stream bounded bytes outside database transactions, store only identity/digest and metadata in PostgreSQL, and preserve version-based compare-and-set. No new distributed system is required.

## Isolated byte measurement candidate

The pure receipt-byte-integrity utility computes SHA-256 over an async stream
with an explicit positive safe-integer byte ceiling, rejects empty streams and
does not return a digest on partial or failed reads. A later comparison must use
an independently trusted server-recorded size and digest, never the upload
request's fileHash. No production call site is added.

The future storage adapter must authorize an exact object and intent before
opening a bounded stream, enforce a request deadline, cancel the upstream
reader on failure, prevent object replacement, independently validate the
file format, and persist the verified digest together with the immutable
object identity and reviewed evidence version. The byte ceiling does not limit
memory already allocated by a misbehaving source. Use a bounded-chunk streaming
adapter and cap concurrency at the service boundary. A digest match is not
proof of safe content, payer identity or financial settlement.

A private bucket with denied overwrites and short-lived access remains the
proposed baseline. Do not depend on Storage versioning preview features for
immutability. No bucket, signed URL, RLS policy, credential, runtime endpoint
or production migration is introduced by this candidate.

## Candidate evidence binding

The isolated binding utility uses a proposed payment-receipts namespace and
opaque server-generated receipts/<UUIDv4> keys. A review must match the exact
intent ID, evidence ID, canonical submittedAt version, object identity, byte
size and SHA-256 digest from trusted server records. A replacement must use a
new object key and new evidence version; never refresh the reviewed binding
silently. A matching binding does not itself prove that the bytes still exist
or establish ownership.

The future adapter must enforce create-only writes (including collision
rejection), prohibit mutation/deletion by untrusted callers, scope reads to
the verified actor, and independently measure bytes. The database must
atomically compare the reviewed binding and financial state before accepting
a decision. Retain original binding/audit history. UUID generation alone
does not enforce immutability, and the proposed namespace is not provisioned
or approved for production. No runtime call sites or storage changes here.

## Local create-only storage rehearsal

The receipt-storage-contract Jest suite uses a disposable local directory and
real exclusive file creation (wx). Concurrent creation of the same key must
have exactly one winner; replacement at the same key fails and preserves the
original bytes. A new evidence version uses a new object. The fixture checks
authorization and reviewed binding before reading, and checks actual bytes
against the recorded measurement before returning them.

The actor and binding records are synthetic and assumed trusted. The local
filesystem does not simulate Supabase Storage RLS, signed URLs, object
versions, retention or provider error semantics. Small fixture bytes may be
buffered; production must use bounded streaming. This test does not prove
that old versions may be read in production or establish a historical access
policy. It only proves preservation in the fixture. No adapter is wired to
runtime, and no provider resources or migration are created.

Before production activation, repeat the contract against an isolated
provider instance with actual actor credentials, deny cross-account reads,
overwrites and deletes, enforce non-reusable keys, reconcile unknown write
outcomes, and validate authorized access to the current or explicitly
permitted historical evidence. Keep the existing release hold intact.

## Unknown upload and persistence outcomes

A future upload workflow needs a durable, server-created reservation before
the object write, scoped to the authorized actor, intent, evidence version,
non-reusable key and logical idempotency key. The reservation is not itself
proof of completed bytes. Expected digest and size must be independently
established by the server, not accepted as trusted from request metadata.

For recovery, reauthorize and resolve the same reservation. Inspect the
exact committed binding and verify stored bytes; never use a reference alone.
A missing object without a committed binding is only a missing observation,
not permission to retry while another upload may be in flight. A complete
verified object without a committed binding is eligible for reconciliation,
not automatic payment confirmation. A matching committed binding can replay.
Partial bytes, a conflicting binding, missing committed bytes or uncertain
provider errors require containment and reconciliation; never overwrite,
silently replace, or automatically delete the object.

The local fixture tests these observations sequentially with real temporary
files and an in-memory simulated commitment record, including failures
before and after that record is stored. This is not durable persistence,
distributed atomicity or a provider-specific recovery implementation.
A future writer must serialize competing finalizers with a database
compare-and-set, retain a stable reservation across retries, distinguish
authoritative not-found from transient errors, and verify the parent payment
state and exact evidence version. Object I/O stays outside the financial
transaction. Retention and cleanup of orphaned or partial objects require a
separately reviewed policy and reconciliation with all live references.
No runtime, migration, storage provisioning or release hold changes here.

## Disposable PostgreSQL reservation rehearsal

The payment-evidence-prisma fixture now creates an experimental table only
after the existing runtime and ownership regressions. It is not a migration
or production model. Two independent clients exercise unique operation and
object keys, same-operation replay, conflicting actor or digest, rollback
before commitment, and exactly one finalization with a stable commit time.
Replacement or terminal review of evidence denies a new finalization.
A committed replay returns the prior reservation result, not authorization
for fresh reads or a current financial decision.

The experiment locks reservation, then evidence, then payment intent; it
never acquires an intent lock before waiting on evidence. It leaves payment,
review task and evidence unchanged. The current writers lock evidence,
review task, then intent; any real writer updating the task must preserve
that order. The initial experiment does not implement financial-term CAS or actual
evidence publication. See the isolated writer-race rehearsal below. Before
deployment, verify full tuple comparison, authenticated reservation
resolution, durable verified object provenance, and recovery of ambiguous
provider outcomes. The synthetic digest is computed before the transaction;
it is not evidence of a real private storage object. No schema pin, migration,
runtime call site or release hold change is authorized.

## Disposable evidence-version uniqueness rehearsal

The experimental reservation table additionally constrains the pair
(evidence_id, evidence_version). Two clients contend with different operation
and object keys for the same version; exactly one binding is accepted, an
exact operation replays, and a competing operation is rejected. Object-key
collisions are distinguished from version conflicts (object collision takes
precedence if both match). A real fixture resubmission creates a new version
that may be reserved with a new key without changing the historical binding.
This is a fixture constraint, not an approved production schema or proof of
provider immutability, ownership, full financial CAS or submit/review races.
No runtime or release-hold changes.

## Disposable actual writer lock-race rehearsal

The fixture uses the actual PaymentEvidenceService submit and review methods
with two independent Prisma clients. Test-only gates pause the holder after
its evidence-row write or lock and signal the competing transaction before
its evidence-row statement. PostgreSQL pg_blocking_pids must report the
expected wait-for edge before release; a bounded observation fails if no
edge is observed. No production transaction timeout is increased.

The four schedules cover submit-first, review-first, finalizer-before-submit
and finalizer-before-review. When the writer wins, the stale finalizer must
reject and leave its reservation uncommitted. When the finalizer wins, the
later real writer may advance evidence; the committed reservation remains
historical and replays its original timestamp, not a new authorization.
Check the real evidence, task, intent, verification and commission outcomes.
This is an isolated rehearsal, not a proof against every lock cycle or an
approval to publish evidence, enable self-service, or add a runtime writer.
Full financial CAS, provider recovery, production ownership and release
holds remain unresolved.

## Disposable financial-term CAS rehearsal

The experimental reservation persists the amount (matching the current
Prisma Float mapping), currency, payment type and nullable lead ID from
trusted fixture intent records. Exact-operation replay must match this
immutable tuple. Fresh finalization compares it with the current parent
row under FOR UPDATE, after the reservation and evidence locks. A mismatch
rejects without committing the reservation or changing financial rows.

The fixture independently mutates each term, exercises lead reassignment
and both NULL transitions, verifies unchanged lead-less finalization,
rejects modified retry tuples and observes real PostgreSQL lock contention
for amount changes in both orders. A prior committed result remains a
historical replay, not a new financial decision. Synthetic direct mutations
are not approved runtime write paths.

This is equality CAS for the four terms used by current submit/review
writers, not an immutable financial revision counter: change-and-restore
(ABA), provider/reference identity, review-task CAS by the finalizer,
trusted production snapshot capture, actual object bytes and authoritative
ownership remain outside this rehearsal. No production migration, runtime
writer, provider integration or release-hold change is authorized.

## Disposable financial revision / ABA rehearsal

After the runtime regression suite, the disposable database adds a fixture-only
bigint revision column and row trigger to payment_intents. A protected term
(amount, currency, type or nullable lead) changing under SQL NULL-safe comparison
increments the revision once per row update. Ordinary explicit revision changes
are rejected; no-op and unrelated metadata updates do not increment it. The
revision rolls back with the underlying transaction. The Prisma model, production
migrations and deployment pins remain unchanged.

Reservation capture reads the four terms and revision from one database row
snapshot. Fresh finalization compares both the persisted tuple and revision under
the parent lock; an exact committed replay remains historical. The fixture tests
committed A-B-A changes for each protected term (including nullable lead), modified
retry revisions, rollback, no-op updates, explicit reset denial and observed
PostgreSQL lock contention for two changes in one transaction in both orders.

This candidate is not a production trigger or an approved role/privilege model.
It does not cover provider/reference identity, status history, review-task CAS,
row deletion/recreation, privileged trigger bypass, authoritative owner capture,
or actual provider object recovery. Invalidated evidence versions require a
separate reconciliation/new-version policy; do not overwrite historical bindings.
No production migration, runtime wiring, storage provisioning or release-hold
change is authorized.

## Disposable review-task CAS rehearsal

The reservation additionally binds the exact pending payment review task ID.
Fresh finalization locks reservation, evidence, matching pending review tasks
and intent in that order; exactly one pending task must match the captured ID.
After the financial tuple and revision checks, its payload must equal the
canonical service snapshot (intent, file URL, amount, currency, type, nullable
lead and evidence version). No task, evidence or financial row is modified by
the finalizer. A historical committed replay is not fresh review authorization.

The fixture checks absent, resolved, replaced and duplicate tasks; every
canonical payload field, extra and null payloads, tampered retry IDs, and actual
row-lock races in both orders. After the deliberate duplicate regressions have
run, only their extra synthetic rows are removed, and a partial unique index
on pending PAYMENT_VERIFICATION tasks for PaymentEvidence entities is added
in the disposable database. It rejects duplicate inserts and reopening a second
pending task, including contention between two independent clients. Historical
resolved rows remain allowed. Existing runtime submit/review race regressions
exercise the new task lock order.

The index is not a production migration or a cleanup policy for real duplicates.
Task identity and equality CAS do not detect task payload ABA, privileged bypass,
or stale capture spanning multiple reads. Production requires authoritative
ownership, trusted atomic capture, provider recovery, review-task history and
an approved expand/backfill/constraint plan. No deployment, schema pin, runtime
wiring, storage provisioning or release hold change is authorized.

## Disposable payment identity CAS rehearsal

The reservation binds the persisted provider, provider reference, internal
reference and idempotency key alongside the existing financial tuple. Capture
these values and the revision from the same intent row; compare under the
parent lock before fresh finalization. The fixture revision trigger also
tracks changes to those four identity fields using NULL-safe comparison.
Exact retries must preserve the original binding. This extends the earlier
financial revision rehearsal; the production schema remains unchanged.

The fixture exercises individual identity drift, provider/providerRef NULL
transitions in both directions, altered retries, A-B-A changes and observed
parent-lock races for reference changes. The actual manual review service
legitimately replaces providerRef on payment confirmation. A prior committed
reservation replays its historical timestamp after this transition without
changing financial records or creating another commission. ProviderRef is
therefore not asserted to be immutable for the payment's entire lifetime.

This is a pre-finalization identity check, not proof of provider settlement,
remote idempotency, identity ownership, or an approved provider reference
lifecycle. Status history, providerData semantics, atomic multi-row capture,
task ABA, authoritative owner checks and ambiguous provider outcomes remain
outside this rehearsal. No runtime identity editing, production migration,
external calls, storage provisioning or release hold change is authorized.

## Disposable atomic capture and reservation rehearsal

The candidate capture accepts a synthetic server-issued operation/object identity
and expected evidence version. Within one ReadCommitted transaction, lock the
evidence, pending review task and intent in that order, validate linkage, version,
status and canonical review payload, derive the binding from persisted rows, and
insert the reservation before releasing the locks. Evidence and intent use FOR
NO KEY UPDATE so ordinary row writers conflict but FK key-share checks remain
compatible. The partial unique pending-task index is already installed for this
rehearsal. A retry reads the immutable existing operation without acquiring a
reservation lock after an evidence lock; finalization retains its previous order.
The low-level insertion helper remains available only for deliberate negative
fixtures, not an approved runtime capture path.

Tests cover rollback after insertion, concurrent exact replay, competing operation
identities for one version, changed retry actor, invalid linkage/version/status,
missing task, stale financial snapshot, and four observed lock races against real
submit/review writers. If capture wins and a writer subsequently advances the
state, fresh finalization must still reject the obsolete reservation. Historical
reservation replay is not authorization to read bytes or finalize a payment.

The fixture actor and object measurement are synthetic; this is not authoritative
production ownership or remote object verification. It does not prove every lock
schedule, protect against privileged/direct key rewrites or task ABA, or solve
provider recovery or stale evidence reconciliation. No migration, runtime wiring,
production provisioning or release-hold change is authorized.

## Disposable durable recovery rehearsal

This fixture combines the persisted reservation and finalizer with actual local
create-only files in a private temporary directory. Recovery checks the synthetic
actor and exact immutable reservation before file access, independently streams and
verifies the stored bytes, then observes the durable commitment. Missing pending
bytes are only an observation; missing committed bytes are an incident. Partial
bytes and transient read errors fail closed. Recovery never uploads, overwrites,
or deletes an object, and verified unbound bytes must still pass finalization's
locked financial and review checks. Fixture-only fault injection and cleanup may
remove or corrupt synthetic objects to exercise denial paths.

The tests simulate lost capture, upload and finalization responses by discarding
successful results, recover from a newly constructed Prisma client, exercise a
real transaction rollback, and require two recovery clients to share one commit
timestamp with one fresh finalization. They also verify denial before file access,
missing committed bytes, partial data, transient I/O and stale evidence. No payment
approval or commission creation is performed by recovery.

This is a local create-only filesystem rehearsal, not a process crash test, a
provider emulator, or evidence of remote read-after-write/immutability guarantees.
The actor and expected byte measurement remain synthetic. No automatic retry of
missing objects, provider-specific error mapping, orphan cleanup policy, production
ownership, migration, runtime wiring or storage provisioning is authorized. The
release hold remains in effect.

## Disposable server-mediated one-attempt capability

The session-gated local receipt fixture adds an opaque 256-bit random
capability, persisted only by its SHA-256 hash. Issuance binds the exact
synthetic Auth subject and session, attested actor, immutable reservation
operation and object key, purpose (CREATE, OBSERVE or RECOVER), and a
database-clock deadline of at most 30 seconds. The existing session gate
checks identity generations and account entitlement; the capability never
replaces those checks. No provider URL or transferable anonymous grant is
issued.

Consumption locks session/identity/account first and then the capability
row, rechecks the exact reservation and purpose, and uses a database-clock
predicate to record a single durable consumption before any file I/O.
Consumed bindings and history cannot be reset by the fixture's normal
UPDATE/DELETE path. Only the winning internal invocation receives the
session hooks extended with the capability deadline, which is rechecked at
the existing authorization boundaries including finalization. No locks are
held across bytes. Failed I/O or lost responses do not restore a consumed
capability; a separately authorized fresh capability can recover the same
immutable operation. The 30-second maximum is a fixture parameter, not a
measured production SLA or provider TTL.

Both roles exercise wrong session/purpose/object, unknown or malformed
capability, concurrent consumption, tampering, expiry before consumption,
expiry after consumption and during reading, session revocation before or
after consumption, I/O error and authorized fresh-capability recovery/replay.
Denial before I/O preserves read/write counters. The original bytes,
financial snapshots and commission counts are preserved. No raw token is
printed or stored in the fixture registry.

This is a server-mediated local-file rehearsal, not a signed-upload URL or
proof of external Storage revocation, interruption or object-version
guarantees. The final deadline check is not an exact commit-time clock
guarantee; an already persisted object cannot be recalled. Real issuance,
provider permissions, generation provenance, quotas, retention/cleanup of
capability history and production authorization are unresolved. Existing
fixture-only account/session helpers are not a permissible runtime bypass.
No production schema, Storage, credentials, endpoints or release hold
changes.

## Disposable exact-object-version commitment

The payment fixture adds a version registry, a current-head generation and
an immutable version commitment. Each synthetic version is staged at a
distinct create-only local path, with measured SHA-256 and byte length.
The registry binds the version to the reservation operation and object
key. The trusted fixture publisher can switch the current head; every
effective switch advances its generation, including a switch back to the
original version in the same transaction.

An authorized RECOVER invocation consumes the existing one-attempt
capability, obtains the current version and independently reads the exact
version bytes outside financial locks. It checks both the registry digest
and the reserved digest/size. At the financial result boundary, after the
reservation lock, finalization acquires a shared head lock and compares
the observed version, generation and immutable metadata. A fresh
commitment records the exact version and generation in the same transaction
as the reservation commitment. Replay requires that original commitment;
a historical reservation without version proof cannot acquire it
retroactively. A different current version, even with identical bytes, or
a changed generation denies replay without changing history.

For each role the isolated tests cover incompatible bytes, same-byte
replacement, ABA, rollback, historical commitment without proof, and both
observed publisher/finalizer lock orders. If publication wins, the
obsolete observation is rejected; an independently authorized new recovery
may commit the new exact version. If finalization wins, the old commitment
is preserved and the subsequent replacement does not relabel it. Version
history and generation tampering are rejected. The publisher stages
versions before locking the head and never acquires financial locks
while holding that head lock.

This models a trusted version-aware object service using local files and
PostgreSQL. It does not establish immutability against direct filesystem
writes, external provider version IDs, provider-side atomic compare-and-set,
or a distributed transaction across Storage and PostgreSQL. Existing
capabilities bind the operation/key; exact version selection happens
during the winning recovery invocation, not at issuance. The fixture
publisher is a trusted fault-injection path, not a user-facing upload
permission. Failed staging may leave orphan bytes; cleanup, missing-version
reconciliation, retention, live provider/session guarantees and production
wiring remain separate gates. Existing unversioned fixture paths do not
authorize a production fallback. No production migration, Storage access,
credential, endpoint or release hold change is introduced.

## Disposable interrupted staging and reconciliation

The version-aware local fixture now rehearses a durable staging intent
allocated before any bytes are written. Its immutable version ID, operation,
attested actor, exact object key, expected SHA-256 and size establish the
provenance required for recovery. Point-in-time inspection distinguishes
awaiting bytes, incomplete or mismatched bytes, unattributed bytes, verified
unregistered versions, registered unpublished versions, published versions,
committed versions and missing or mismatched committed bytes. Unknown I/O
is not proof of absence. Legacy versions without a staging intent are
unclassified, not automatically adopted.

Registration recovery consumes a fresh RECOVER capability and reuses the
existing session and owner checks. It independently measures the exact
staged version outside database locks, then serializes registration on the
immutable staging row and checks the stored binding again. Two independent
clients may recover the same version but only one inserts the version row.
A rolled-back registration does not erase the staging intent or bytes.
Registration never publishes a head, commits a reservation or creates a
payment/commission. Explicit trusted fixture publication and authorized
finalization remain separate operations.

Both roles simulate missing, partial and complete bytes, unknown objects
with identical content, registration rollback and concurrent recovery,
publication followed by commitment, and deliberate loss of committed bytes.
The last case must be reported as an incident without relabeling or
deleting the historical commitment. The fixture's only deliberate file
removal is fault injection against synthetic data.

This is a point-query rehearsal, not a complete inventory, a real process
crash or an external Storage emulator. Staging writes are controlled fault
injection, not an implemented upload endpoint. Inspection is not exposed
to users and its classifications do not authorize deletion, quarantine or
publication. Capabilities still bind reservation/key rather than a specific
staged version at issuance; registration checks the immutable staging
provenance for the selected version. The trusted local file immutability
assumption remains. Real upload orchestration, bounded inventory
reconciliation, in-flight transfer discrimination, retention, provider
semantics and production permissions remain unresolved. No production
Storage, migration, credential, endpoint or release hold change.

## Disposable bounded read-only inventory reconciliation

The local version fixture now exercises two independent inventory sources.
The database reader uses indexed UUID keyset pages over staging and version
registries, merges and deduplicates at most twice the page size plus two
IDs, and returns a continuation cursor. Each page classifies at most 25
versions with sequential bounded byte measurements. The physical reader
uses an open directory iterator, examines at most 25 entries per page
including known and unsupported entries, and reports unregistered files
separately. Invalid filenames and nonregular entries are not opened or
echoed. Both readers are read-only; neither may register, publish, delete,
quarantine or alter a financial commitment.

Pending staging observations are labeled recent or aged unresolved using
the database clock and a synthetic one-hour threshold. Age alone does not
establish active transfer or abandonment. No lease, heartbeat, provider
upload status, retention period or cleanup decision is inferred. Legacy
versions remain unclassified; known commitments with missing bytes are
reported as incidents without manufacturing replacement evidence.

The regression traverses multiple small pages across both roles, checks
deduplication, strictly advancing database cursors, invalid input rejection,
unknown files, symlinks, unsupported entries, recent and aged staging,
and missing committed bytes. It compares database snapshots before and
after the scan and verifies retained synthetic bytes. Whole-inventory
snapshot reads occur only in the disposable test assertions, not in the
paginated readers.

The database pages and directory observations are not a cross-system
consistent snapshot. New entries before a cursor or concurrent changes may
require a subsequent reconciliation pass. The directory iterator is
resumable only within its open handle, not across process restart; a real
provider adapter needs its own bounded continuation and scan budget.
The local lstat check assumes a trusted fixture directory and is not an
atomic defense against privileged filesystem mutation. Production
inventory, durable scan checkpoints, total job budgets, activity leases,
authorization, retention, quotas and provider semantics remain unproven.
No production Storage, migration, credentials, endpoint or release hold
changes.

## Disposable staging recovery lease and generation fence

The local fixture now records one current recovery-worker lease per immutable
staging intent. Acquisition and heartbeat require the existing session,
identity-generation, account and exact reservation checks. A lease binds the
worker UUID, Auth subject, session and staging version, with a database-clock
deadline and a monotonic generation. Acquisition serializes on the staging
row; a current lease excludes competing acquisition. Heartbeat only extends
the current unexpired matching generation. Reacquisition after expiration
increments the generation even if the same worker and session return.

Registration of leased versions requires a fresh RECOVER capability and the
exact current lease. It checks the lease before measuring bytes, under
the staging lock before registration, and again at the transaction result
boundary. The lock order is session/identity/account, staging, lease.
Earlier unleased fixture cases remain separate; a leased staging row
cannot use the unleased registration path. No database locks are held
during byte measurement. The generation fence prevents a stale worker from
registering or replaying a newer grant.

Inventory reports LEASE_CURRENT_UNRESOLVED or LEASE_EXPIRED_UNRESOLVED
for pending staging observations with a known lease. These labels describe
execution authority, not proof of physical transfer activity or abandonment.
A lease expiration does not authorize deletion, overwriting, publication or
payment settlement.

Both roles exercise an observed concurrent claim, matching heartbeat,
wrong-session denial, expired lease, same-worker/session reacquisition,
stale generation denial, registration rollback and exact replay. Tests
preserve bytes, financial snapshots and commission counts. Generation
reset and deletion are denied by fixture triggers. The lease table stores
the current generation, not a complete append-only acquisition audit.

This is a recovery-registration fence, not a lease-aware upload endpoint
or cancellation mechanism for an external transfer. The synthetic writer
still performs a controlled create-only write; remote in-flight writers,
version-level write capability binding, crash recovery, retention and
durable job checkpoints remain unproven. The 1–30 second TTL is an
experimental bound, not an operational production policy. Direct
privileged SQL is outside the application trust boundary. No production
Storage, schema migration, credentials, endpoint or release hold changes.

## Disposable durable database inventory checkpoints

A synthetic reconciliation run now persists its fixed page size, cursor,
monotonic revision, observed count and completion flag. Each page has an
immutable request receipt and deduplicated per-version findings. Inspection
uses the existing bounded database inventory reader outside transactions.
The short commit transaction locks the run, checks its expected revision
and cursor, inserts the page receipt and findings, and advances the cursor
atomically. An exact retry returns the original receipt even after the
run completes. A different request against an advanced revision fails
closed. No financial or object rows are modified.

The invocation budget permits one to three pages, each with at most 25
versions, for a maximum of 75 classified versions per invocation. This
bounds work by item count, not elapsed time, network calls or total run
duration. A new database client resumes from the last durable cursor.
The fixture exercises rollback after all checkpoint writes, lost-response
replay, two observed row-lock races (same request and distinct request),
bounded continuation, completion, immutable findings, and unchanged
evidence records. Whole-inventory reads are confined to regression
assertions.

Only the database inventory is checkpointed. Physical directory iteration
still has no restart-stable cursor. The observations are point-in-time,
not a consistent cross-system snapshot, and new UUIDs before the cursor
can require another pass. Repeated inspection after an interruption is
allowed; only persisted findings and checkpoint advancement are
idempotent. No scheduler, worker lease for scan jobs, live operator
authorization, durable provider continuation, wall-clock deadline,
retention or production policy is established. The scan tables are
disposable metadata only. No production Storage, migration, credentials,
endpoint, deployment or release hold changes.
