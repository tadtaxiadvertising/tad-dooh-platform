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

## CI module resolution evidence

Run 52030920358 proved the same entrypoint and working directory can
resolve different module paths. Preflight resolved the pnpm virtual store
and generated client; the actual fixture resolved the workspace symlink,
with the same real file but no generated module resolution. Both general
CI and Docker passed. The reason for the different resolver behavior is
not yet established. Pin normal Node canonical symlink resolution with
explicit negative preserve-symlinks flags for both fixture invocations.
Assert canonical resolution and generated-client availability before
import, and record only allowlisted flag presence (not environment values).
No alternate client import, fallback package, lockfile change or bypass.
The fixture still must pass its entire SQL, crypto and cleanup contract.

Run 52031810462 confirmed both explicit canonical flags were present and
no inherited positive preserve-symlinks flags were detected, yet the later
entrypoint still resolved the workspace symlink. This disproves the flags
alone as a sufficient remedy. Run the entire bridge in one process started
from the previously successful generation/preflight step. Load the exact
API Prisma client and receiver before launching the unchanged isolated SQL
preparation as a child shell. Retain the canonical path assertion, the 14
inherited markers, all bridge assertions and checked graceful cleanup.
No fallback import or dependency change. The deeper resolution discrepancy
remains open pending evidence; a separate native financial CI failure is
tracked under #707.
