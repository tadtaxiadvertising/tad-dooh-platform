# Player recovery after authority revocation (proposed)

Follow-up #1119, #1120 and #377. The isolated server fixture advances from
generation 1 to revoked generations 2 and 3, then commits verified rotation
to 4. The lifecycle fence updates the current authority row; it is explicitly
not an audit ledger. The ordinary local confirmation candidate requires
source generation equality with its current pointer (or generation 1
bootstrap). Do not relax that invariant.

## Decision

Keep ordinary confirmation unchanged. Require a separate recovery ceremony
when the last locally confirmed generation differs from the server-approved
source. A successful remote rotation alone is insufficient to authorize
recovery of a stale local pointer. Missing evidence fails closed.

A future durable recovery approval must bind a unique recovery request,
immutable device row, classified actor and current owner, last acknowledged
local generation and fingerprint, server source generation, exact rotation
request and new fingerprint. Require independent authentication, authorization,
verified possession of the staged new key, and a committed current binding.
Establish provenance of the previous binding and intervening lifecycle
transitions through authoritative records; do not infer skipped revocations
from a counter or missing playback key. If provenance is incomplete, use
manual quarantine/reconciliation; never synthesize historical authority.
The approval and completion receipt must be immutable and idempotent.
No authorization transfer from a former owner; cross-owner recovery is a
separate reviewed workflow.

A later local recovery transaction may compare the exact old pointer against
this approved record, add a distinct recovery receipt and advance only to
the exact committed target. Recheck staged key identity. No implicit key
generation, historical receipt edits or queue rebinding. Stored evidence is
not a live credential. Device-local rollback/tampering and missing original
keys require independent server handling.

## Verification

This PR adds browser negative tests for a well-shaped ordinary confirmation
across a generation gap, exact replay of the retained current pointer, and
later-generation bootstrap without an existing pointer. Assert both scoped
queues and legacy queue unchanged. No recovery success path is implemented.
Before implementing it, prove durable authorization, revocation provenance,
current authority fencing and committed response in isolated PostgreSQL;
then test atomic local CAS, crash, duplicate/conflicting approvals and
two-tab recovery in Chromium. Preserve every prior negative regression.

At 10x, use indexed bounded lookups and explicit retention policy rather
than scanning authority history or processing unlimited approvals. No
production migration, grants, routes, key retirement or financial changes.
