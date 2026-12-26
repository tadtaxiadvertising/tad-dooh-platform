# PoP canonical write containment (#377)

Runtime fix: raw SQL failure previously fell back to ORM writes with an
untruncated timestamp and different conflict semantics. A batch also
committed independent 100-event chunks before a later failure. Unknown
SQL outcomes must not authorize a second write using a different key.

Keep the existing minute-slot financial policy and seven bound parameters
per canonical row. A bounded batch of at most 200 events uses one atomic
PostgreSQL statement (at most 1400 parameters). Canonicalization covers
the full batch, keeps END priority, and preserves exact retry behavior
for existing minute slots. Raw SQL errors propagate; the player retains
events on non-success responses. Missing timestamps keep the legacy server
time behavior, using a single receive time within each batch.

This change intentionally fails closed if schema/dedup constraints are
missing. It does not introduce per-event receipts or broaden the five-minute
window, change auth or solve historical billability. Verify actual schema,
unique index and privileges before rollout. Existing financial reporting
and approved verified completion policy remain unchanged. At 10x the
statement remains bounded, but measure latency, quota, contention and
retry rates against real staging. No production data or deployment.
