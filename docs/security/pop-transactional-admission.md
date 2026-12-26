# Playback transactional admission containment (#377)

Runtime change: the controller's early device status, tablet key and active
campaign checks are not a transactional authorization boundary. Both actual
canonical write methods now require the existing tablet key and acquire
FOR SHARE locks on the current OPERATIVO device, matching credential, and
the exact videos and active campaigns inside the same Prisma transaction
as the write. Failure propagates without an ACK. The credential comparison
is performed server-side; no stored token is returned to the client or
included in the lock query parameters. Existing quota mutation remains
outside the transaction; rejected races may consume quota but do not
authorize a write. Existing minute deduplication and historical timestamp
policy remain unchanged.

FOR SHARE conflicts with row updates/deletes and permits concurrent readers.
Review cross-writer lock ordering, database grants and actual schema,
particularly campaign deletion/update paths, in staging. Deadlock/timeout
must fail closed and retain the client queue; no automatic retry here.
At 10x measure connection and row lock pressure including heartbeats,
campaign changes and playback. Mock regressions check current authority
and query/write order, not PostgreSQL concurrency. Real two-session and
actual Prisma staging evidence remains required before deployment.

This is a containment of the existing legacy key path, not a new device
issuer or generation/ownership fence. It does not prevent same-key ABA,
establish physical possession, certify assignment/simulation eligibility,
or make historical events billable. No schema, production grants or
deployment. Per-event receipts, device generation and real runtime
principal remain P0/P1 release gates.

## Isolated concurrency evidence

Run 51985885632 reached the transactional admission assertions marker,
but failed cleanup with ENOTDIR on the PostgreSQL Unix socket. It is not
an approved run. The fixture now disconnects, gracefully stops PostgreSQL
and removes only empty fixture directories, using the established payroll
fixture pattern. The PASS marker is emitted only after successful cleanup.
A fresh full run is required. The test exercises the actual service with
Prisma and a reduced synthetic schema, not the live deployment or grants.
