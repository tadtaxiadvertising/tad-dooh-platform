# PoP read failure containment (#377/#379)

Runtime bug: the previous readonly getAll request error resolved [] and
request success resolved before transaction completion. An unreadable queue
could be reported as empty or a later-aborted read could start delivery.
The fix waits for committed readonly completion, rejects errors/aborts,
and handles rejection in reconnect, visibility and periodic callers without
logging raw payloads. Existing write/ACK storage keys, schema, HTTP protocol,
batch size, single-flight and deletion logic remain unchanged.

The dedicated Chromium rehearsal executes the actual queue with real IndexedDB
and synthetic loopback ACKs; injected synchronous read throw, request failure,
and abort after request success must preserve three events and send zero
requests. Recovery drains a bounded batch of two then one and confirms
a genuinely empty queue. The previous mixed-version storage rehearsal is
also run unchanged. This is not proof of production HTTP authorization,
historical receipt acceptance, physical tablet behavior or financial eligibility.

The existing rollback source allowlist intentionally remains unchanged:
this modified queue is BLOCK_UNREVIEWED_SOURCE until its exact new source
hash is independently reviewed against fresh CI/browser evidence. Never
bypass or clear queue data. Do not deploy solely because this PR is merged.
Existing missing tablet credential and stale historical event acceptance
remain separate P0/P1 blockers. No production data, schema or deployments.
