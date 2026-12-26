# First-key enrollment boundary experiment (#233)

Fixture only: a new device has no authority generation to fence pending
approvals. This experiment uses an immutable pre-reviewed approval bound
to a classified administrator, device, driver, key fingerprint and unique
transcript hash. A lifecycle transition permanently invalidates existing
approvals even before the first generation exists (including owner ABA).
The first authorized enrollment inserts generation 1 and a unique durable
receipt together. Exact current replay acknowledges only. Competing keys,
cross-device key reuse, revoked actor, stale approval and revoked replay
deny. A conflicting unique insert rolls back the transaction; callers
must map such conflicts safely. No replacement or upsert.

The first-key approval is seeded by the privileged synthetic test principal,
not a real operator ceremony or a public endpoint. The proof values are
trusted synthetic verifier outputs, not cryptographic verification. The
prior #1089 bridge verifies rotation signatures, not initial physical trust.
A production design must bind initial enrollment to a distinct signing
purpose and durable approved transcript, prove trusted physical/operator
review, lock the device during approval creation, bind the actual session,
restrict all mutation entry points and maintain key history across recovery.

The added invoker lifecycle trigger uses row_security=off to fail closed;
it has no runtime grants and is NOT approved for deployment (incompatible
restricted writers may fail). It does not solve the earlier least-privilege
fence's RLS policy drift risk. Review all writers, lock ordering, actual
principal, schema, permission drift, real Android and backup/restore
before migration. Existing authority rows are not backfilled or reset.
No production change, token issuer, or live data access.
