# Enrolled key to signed playback receipt bridge

PR #1106 introduced a standalone candidate binding table. The existing
first-key enrollment contract already commits the device UUID, generation
and fingerprint in an immutable receipt alongside authority. Its immutable
approval supplies the driver. The experiment uses a security-invoker
join view with the same binding interface, not a second mutable or seeded
association. Do not apply the standalone table and the alternative view
together. These are still fixture objects, not a production schema decision.

Reuse the complete existing authority/rotation/possession/first enrollment
fixture and real first-key verifier in a fresh process. In the bridge,
the real SQL enrollment writer runs in a transaction that is forced to
roll back: the issuing transaction sees the view, another Prisma session
does not, and the actual signed receiver denies the uncommitted key.
After the real verifier commits enrollment, the exact receipt permits
signed playback, with replay deduplication. Test wrong key, unauthorized
view access, attempted view/receipt mutation, and status ABA using the
existing lifecycle trigger (generation 1 to 3, revoked). The immutable
historical binding remains visible to the fixture principal but cannot
authorize old generation. Zero commercial playback rows.

No production DDL, endpoint, grant, backfill, enrollment ceremony or
credential issuance. The synthetic operator approval is not physical
trust. Future schema/least-privilege review must decide which canonical
receipt representation is deployed, with no duplicate authority source.
The full existing chain uses disposable PG, local socket only; separate
candidate view with no runtime grant. Rotation fingerprint binding,
browser signing, authenticated HTTP header parsing/rate limiting,
historical reconciliation and financial eligibility remain gates.
