# Signed playback with rotated generation rehearsal

Keep the original first-generation receiver behavior and share its existing
strict signed-body verification and durable receipt adapter with an unwired
alternative. Accept only canonical positive bigint generation strings.
The alternative queries an isolated security-invoker/barrier view of the
current operational unrevoked authority, immutable approved key history,
and permanent fingerprint reservation. A rotated binding also requires
durable challenge material. All request fields, SPKI, signature, time,
body, event scope and exact receipt checks remain in the existing code.
This fixture view is not a production schema or a runtime permission grant.

Test actual enrollment generation 1, then revoked generations 2/3,
approved generation 4 with durable material and fresh process verifier.
No receipt before commit or after rollback; new/replay exact acknowledgments
only after commit; old key, old generation, noncanonical generations and
bare generation 5 denied. Reclassifying a generation-1 event UUID as
generation 4 produces no positive receipt. A real concurrent rotation
holds the device lock; signed playback observes previous committed binding
but blocks in the receipt adapter until rotation commits. It must fail
with authority changed and zero receipt for that event. Preserve all
prior reservation, expiration and commercial sentinel checks.

Production gates: deployable schema and grants, trusted actor/session and
approval issuance, strict runtime principal, durable material on every
writer, actual player signing/HTTP integration, historical reconciliation,
and performance at 10x. The existing expiration test covers device-lock
contention; expiry after challenge consumption while waiting on the
fingerprint reservation is not certified here. No production activation,
migration, billing or queue changes.
