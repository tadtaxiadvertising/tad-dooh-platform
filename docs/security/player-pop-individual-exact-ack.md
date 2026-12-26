# Individual playback receipt acknowledgment candidate (#377, #1099, #1100)

The current aggregate ACK cannot prove which individual event was received.
The separate candidate queue now accepts a versioned TAD-POP-RECEIPT-V1
envelope of receipts. Each positive receipt carries status RECEIVED_NEW
or RECEIVED_REPLAY and the exact persisted event fields: immutable device
row, generation, hardware snapshot, event UUID, video, kind, original
millisecond timestamp and nullable coordinates.

Only events in the actual sent snapshot and exact current scope can be
acknowledged. A valid subset deletes only its covered rows; omitted rows
remain pending. Empty receipts are a no-op. Unknown, duplicate, negative,
cross-scope, malformed or mismatched receipts reject the complete response
before touching IndexedDB. Read and delete share one committed transaction;
changed local rows abort all deletes. A concurrent already-removed row is
a no-op. The return count measures actual committed local removals.

This is an unwired cleanup candidate. An echo is not proof of authenticity
or server commit. The future authenticated HTTP adapter must require a
successful response from the durable writer, construct receipts from
committed stored rows (not blindly echo the request), use the exact sent
snapshot, and never invoke cleanup on error. No client-side signature or
boolean flag is claimed to prove server authority. The API fixture still
returns status only; real response adapter and live permissions remain
unimplemented. No legacy queue migration, production capture, transport,
credential issuance or financial promotion. Earlier generations remain
separate and require approved recovery/reconciliation.

Browser rehearsal extends the existing persistent-profile test: invalid
ACKs, exact subset, transaction abort after delete success, changed row
rollback, replay, restart and concurrent cleanup, plus isolation from
another generation and legacy queue. All records and receipts are synthetic.
At 10x the client processes at most 200 events/receipts per transaction;
measure backlog, contention and real-device storage. No production change.

## Transaction terminal-event regression

Run 51992833175 reached the persisted identity marker, then failed because
an explicit conflict abort generated a request error before the terminal
transaction abort. Rejecting in tx.onerror masked the specific conflict.
Cleanup now settles only on transaction complete/abort; default IndexedDB
error handling is not suppressed. The abort-after-delete test includes two
receipts, and the changed-row test still requires the exact conflict code
and equality of all retained rows. A fresh full browser run is required.
