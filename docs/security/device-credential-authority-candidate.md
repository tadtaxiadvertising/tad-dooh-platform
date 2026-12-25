# Device credential authority candidate (#233)

Status: isolated candidate, not an applied migration or active authorization.

The DeviceTokenGuard currently validates JWT signature, purpose, expiration,
hardware identity and operational state, but has no credential generation or
owner binding. A still-unexpired token is not durably revoked by suspension
followed by reactivation. The existing synthetic pairing receipts already model
generation and revocation, but there is no deployed authority schema.

The additive candidate uses a UUID device row (not a reusable hardware label),
the current authorized driver, positive bigint generation and revoked_at.
No credentials are stored, no existing device is automatically enrolled,
no runtime permissions are granted. The candidate fixture tests a fail-closed
lookup, CAS transitions, rollback, suspension/reactivation, owner A→B→A and
restricted deletion. These are synthetic SQL examples, not production writers.
The database CHECK alone does NOT enforce monotonic generation; reviewed
transactional writers and constrained grants are required.

Before integration:
- Compare physical schema and principal in a restored, isolated environment.
- Inventory ALL status, pairing, owner, bulk, admin and device lifecycle
  writers. An owner/status change must atomically rotate or revoke authority,
  including reactivation and reassign-back; guard lookup alone cannot prevent ABA.
- Require independently classified actor and authorized pairing challenge.
  Persist idempotent transition/audit receipts; never reset generation or delete
  authority to re-enroll. Check actual concurrent writers and lost ACK recovery.
- Bind credential claims to row UUID, hardware, owner and generation
  (canonical decimal string for bigint, not lossy JS numbers), issuer,
  audience, bounded TTL and purpose. Verify before access. For critical writes,
  recheck within the business transaction or equivalent atomic fence; a guard
  check alone is not a race-free write authorization.
- Preserve old queue entries and media; revocation stops authorization, not
  evidence retention. Do not attribute old proofs to a new owner automatically.
- Test real token issuance, rotation, compromise/revocation, concurrency,
  rollback, existing credentials, offline reconnect and 10x traffic.
  Maintain indexed lookup; do not add request-path polling or blanket RLS bypass.
- Use expand/migrate/contract with reviewed recovery evidence. Do not apply
  this candidate, grant permissions, wire guards or enable production issuance
  before the above gates.
