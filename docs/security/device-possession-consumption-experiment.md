# Atomic device possession consumption experiment

Disposable SQL fixture, independent of pending #1085. It accepts synthetic
trusted verifier outputs, NOT raw signatures or proof of key ownership.
The challenge binds an immutable approved request and key/transcript hashes;
nonce hash is unique. The first authorized rotation and challenge consumption
commit together, or both roll back. A retry of the same current operation
returns a receipt acknowledgement only, never a token or another rotation.
Expired challenges are denied; a challenge expiring while waiting rolls back
a new rotation. Device revocation denies further replay.

The test observes a real PostgreSQL lock wait with two sessions and checks
generation, receipt and consumption counts. The challenge-first lock order is
an experiment with no competing challenge writer, not an accredited global lock
order. The current fixture invokes as a privileged synthetic principal; the
underlying fixture rotation functions are not production entry points.

Remaining integration: bind canonical transcript and actual crypto verifier
from #1085 to trusted persisted challenge data; authenticate the actual actor
and session; prove initial key trust; enforce challenge and receipt invariants
at the only authorized mutation boundary; prevent alternate writer bypass;
verify actual role, RLS, physical schema, expiry after lock waits and global
lock order. Never accept client-supplied "verified" results or digest as
proof. Do not allow receipt replay to mint new credentials. Do not deploy
this SQL or grant access. No change to runtime, player queue, production data
or financial authority.
