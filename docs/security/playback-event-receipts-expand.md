# Durable PoP intake expansion candidate (#377)

Current production-path code still uses a minute-slot deduplication policy:
distinct events within one minute may be represented by one commercial row.
The aggregate ACK is not a durable per-event receipt. Introduce a separate
append-only intake table candidate, with exact original timestamp and event
fields, stable event UUID scoped by immutable device row ID, driver and
generation snapshots, and a server receive timestamp. Do not insert into
playback_events or change any financial calculation during intake.

Synthetic writer requires the caller to have already verified the device
and generation, then locks and rechecks device/authority inside the same
transaction. Same event UUID and exact payload under the same current
generation returns replay; changed payload or reuse under another
generation returns conflict. Revoked authority denies even replay.
Historical and archived-video events may be received but are NOT billable.
New event UUIDs must be generated once and durably persisted by the player;
existing tuple IDs and legacy records require a separate reconciliation
design (no invented IDs per retry or bulk clearing). No video FK because
historical media may no longer exist. No promotion to commercial rows,
no status inferred from reception. A future reconciliation ledger must
record explicit decisions and idempotent financial effects.

DDL is an EXPAND candidate, not a Prisma migration. Fixture-only writer
is privileged and not a public endpoint; no runtime grants. Real
credential issuance, authority generation, writer permissions, schema
identity, backup, staging, rate and storage limits, offline eligibility,
privacy/retention policy and exact client ACK contract remain blockers.
Append-only history requires approved retention/archival policy before
production; at 10x measure rows/day, storage, index growth and backlog drain.
Synthetic PostgreSQL regression covers immutable records, exact replay,
same-minute different events, conflicting payloads, rollback, actual
concurrent retries and generation change, and zero commercial rows.
No production database changes or deployment.
