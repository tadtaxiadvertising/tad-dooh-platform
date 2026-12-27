# Atomic cross-device fingerprint reservation rehearsal

Fixture-only experiment. The previous history view detects ambiguity at
read time but does not serialize concurrent writers on distinct device
rows. A unique fingerprint reservation tied to an immutable device row
provides one serialization point across enrollment and rotation.
Reservation persists after revocation, is never reassigned, and allows
same-device reuse (a separate key lifecycle policy is still needed).
The fixture seeds only existing synthetic verified history, fails on
any ambiguous fingerprint, and installs triggers within one transaction.
No production backfill, migration or grants.

First-key receipt insertion and verified challenge consumption reserve the
fingerprint in the existing transaction. Rotation trigger derives owner
from the exact receipt/challenge/approval history, not user data. Bare
rotation has no verified key. A conflicting reservation raises 23505
and rolls back the entire writer. At READ COMMITTED, separate readback
after ON CONFLICT sees the committed owner; other isolation levels may
fail closed via serialization error. No security-definer privilege.
All untrusted roles have no direct reservation/writer grants.

The full prior chain is rerun. Actual P-256 proof is verified for both
contenders in a synthetic trusted approval context. An enrollment rollback
first proves reservation/authority/receipt atomicity; then rotation holds
its transaction while enrollment on a distinct device contends. Observe
the actual PG lock, independent uncommitted invisibility, one winner,
losing enrollment rollback, idempotent winner replay and permanent denial
of reassignment. Check immutable reservation, grants, zero commercial rows.
This tests rotation-wins ordering only; reverse/concurrent rollback,
strict actual runtime principal, durable challenge material, trusted
operator ceremony and broader signed receiver remain pending.
At 10x, PK-backed lookup/reservation is bounded by one key, but
hot-key contention, quota and full chain query plans require load tests.

## Driver error contract

Run 52037805314 reached real lock contention and the losing Prisma call
reported SQLSTATE 23505, but message N/A instead of the custom PostgreSQL
message. The test now requires structured Prisma P2010/meta.code 23505
on both initial contention and retry. A separate direct psql call to the
same losing enrollment must fail with SQLSTATE 23505 and exact server
message PLAYBACK_KEY_ALREADY_RESERVED. All original post-rollback state,
owner, replay, mutation and grant assertions remain required. No SQL
constraint, trigger, writer or authorization behavior changed.

## Reverse ordering and blocked contender after rollback

Extend the same isolated full chain with two distinct P-256 keys and
synthetic approved enrollment/rotation pairs. For both, verify actual
proofs, hold the enrollment transaction after reservation, and require
pg_blocking_pids to identify that exact backend as the rotation blocker.
The independent psql session cannot see the uncommitted reservation.
When enrollment commits, rotation fails with structured SQLSTATE 23505,
its generation/receipt/challenge stay unchanged, and revocation of the
winner does not release the historical reservation. When enrollment
rolls back, the waiting rotation commits, with no losing enrollment
records; replay is idempotent and cross-device reuse remains denied.
No changes to SQL constraints, writer functions, production behavior,
or existing checks. This adds the two tested orderings; it does not
certify production writer permissions, all isolation levels or load.
