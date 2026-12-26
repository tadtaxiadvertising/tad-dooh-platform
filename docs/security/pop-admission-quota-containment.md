# Playback admission and quota containment (#377)

The single-event controller previously charged the database-backed device
quota before checking its tablet key. A caller admitted by the outer user
guard but lacking the device key could consume another tablet's quota.
Require device/key/media/timestamp validation before quota mutation on the
single route, and timestamp validation before quota on the batch route.
Reject null, non-string, empty, whitespace-padded and oversized identifiers
before lookups. Reject non-string tablet keys. No change to the existing
five-minute acceptance window, rate limit, minute-slot write policy or
credential requirements.

Read-only connected-schema review found a valid ready immediate nonpartial
unique index on (device_id, video_id, timestamp). The observed video_id
column is nullable despite the Prisma required field. This does not prove
data loss or authorize a NOT NULL migration; verify all writers and actual
runtime schema before changing constraints. The admission guard is not a
database invariant. No production schema or data mutations.

Invalid-key requests still perform bounded device/key reads; perimeter
rate limits and actual service principal remain deployment gates. A valid
key can still consume its own quota and authorization may change between
checks and write; atomic authorization and durable per-event receipts,
offline historical reconciliation and actual provisioned credentials
remain separate blockers. At 10x verify lookup load and rate limiting
under invalid-key traffic. No production deployment.
