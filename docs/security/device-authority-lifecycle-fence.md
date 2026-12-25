# Device authority lifecycle fence candidate

This extension to #1078 is an isolated design experiment. It is NOT an active
migration or authorization mechanism. The current deployed principal and write
surface have not been accredited. The current guard does not consult this table.

The database-level fence revokes existing authority when the actual hardware,
owner or administrative status changes, even through a direct SQL writer.
An unchanged value or telemetry-only update does not fire it. No authority
row is created automatically. A separate reviewed issuer must authorize
rotation, owner binding and durable receipts; an increment alone is not proof
of authorization.

The authority table rejects key mutation, generation reset, skipped generations,
deletion and truncation. This is defense in depth, not protection against a
privileged owner who can disable triggers. It is not an audit ledger.

The trigger runs as invoker with row_security=off to detect RLS-filtered
updates rather than silently omit revocation. This can deliberately reject
legitimate restricted lifecycle writers, even when a policy otherwise allows
access. Do not grant BYPASSRLS or broaden privileges to make it pass.
Choose and test a least-privilege transactional boundary before deployment;
evaluate explicit writer procedures versus a narrowly scoped database fence.
The contract tests the reduced schema and one restricted role, not the actual
application principal. A missing table or missing permissions is a failure,
not a reason to bypass the guard.

Deploy neither this candidate nor #1078 before confirming #1079, resolving
historical administrative status provenance, reviewing driver/device lock
ordering, bulk updates, real enum types and foreign keys, and running real
concurrent transactions including deadlock/rollback/retry and lost receipts.
Authorization must also be fenced at critical writes, not only at guard
lookup. Preserve offline events, including revoked/previous-owner evidence;
do not automatically bill or reattribute them. At 10x volume measure row locks
and contention, especially bulk lifecycle changes. No per-heartbeat rotation.

No production data, secrets, runtime permissions, migrations or token issuance.
