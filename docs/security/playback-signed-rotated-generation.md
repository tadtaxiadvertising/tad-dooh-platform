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

## Regression: expiry while reserving a fingerprint

The existing consume writer checks clock_timestamp before setting
consumed_at, then its AFTER UPDATE trigger reserves the fingerprint.
That unique-index operation can wait on a different device's transaction.
Source review identifies a possible gap: no clock recheck follows that
wait. This draft deliberately adds a fail-closed regression before
changing the writer. A verified first enrollment holds the same key
provisionally, a verified rotation blocks on its exact backend while
still valid, then the holder rolls back only after the database clock
passes challenge expiry. Require 23514, unchanged authority, no receipt,
no consumption, no reservation and no commercial write. The observed
bounded synthetic result is logged before the assertions, to distinguish
an actual late commit from a fixture failure. No SQL or authorization
changes yet; a failing regression is not eligible for merge. This is
statement-level expiry fencing, not a proof of wall-clock-at-COMMIT
semantics for arbitrary caller-managed transactions.

### Reproduced defect and minimal correction

Run 52057642195 (job 160963046587) observed the exact blocking scenario
and then reported COMMITTED_NEW, generationChanged=true, receipts=1,
reservations=1, consumed=true after expiry. The regression failed as
intended. This establishes the missing post-trigger clock recheck in the
fixture, not a live production incident.

The consume function now rechecks clock_timestamp immediately after the
UPDATE and all synchronous triggers return. Expiry raises SQLSTATE 23514
rather than returning a normal denial after writes, so the entire
statement/transaction rolls back. No trigger, uniqueness constraint,
lock order, authorization rule, receipt timestamp, or expiry interval
is relaxed. The exact same regression assertions and full inherited
chain must pass before merge. This protects completion of the writer;
commit-time semantics for an arbitrarily delayed outer transaction are
still not guaranteed. No production migration or activation.
