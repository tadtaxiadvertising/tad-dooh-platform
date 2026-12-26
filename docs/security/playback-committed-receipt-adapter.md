# Committed receipt adapter candidate (#377, #1099, #1101)

The SQL fixture previously returned only status, while the player now
requires exact versioned per-event receipts. This unwired Prisma adapter
validates bounded input against a trusted device scope, rechecks device
and current generation under shared locks, inserts immutable receipts
using bound SQL values, and reads the persisted rows in the same
READ COMMITTED transaction. The envelope is returned after the transaction
promise resolves. Existing matching rows acknowledge replay; existing
conflicting rows receive no positive receipt. New rows that cannot be
read back exactly trigger rollback. No caller-supplied verified flag
or request echo is used as a receipt. Driver identity is not returned.
No access to playback_events or financial tables.

The isolated test invokes the actual TypeScript adapter with generated
Prisma and reduced candidate PostgreSQL schema. It checks exact new/replay
responses, conflicting subset, input and scope rejection, forced rollback,
concurrent retry with observed database lock and no early confirmation,
and revoked authority. All data is synthetic. At 10x, the writer uses
a bounded 200-event insert and readback; measure rate, index growth,
connection contention and storage. Real runtime rate limiting, body limits,
principal grants and deployed-schema validation are release gates.

This class does NOT authenticate its caller. The scope must be derived
from a verified device credential, not HTTP JSON. No Nest provider or
controller is registered, no grants, migration, HTTP transport, player
capture or billing integration is enabled. Actual credential issuance,
historical generation recovery, commercial eligibility and retention
remain separate blockers. No production changes.
