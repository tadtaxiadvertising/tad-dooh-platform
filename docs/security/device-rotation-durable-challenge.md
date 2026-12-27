# Durable rotation challenge material rehearsal

The verified possession bridge formerly retained the nonce and issuance
timestamp in the issuer process. This fixture persists canonical nonce
and issued_at_ms beside the immutable possession challenge in the same
transaction as synthetic approval/challenge creation. A restricted
read-only lookup joins the exact server records. The insert trigger
checks nonce hash, transcript agreement, unconsumed state, and bounded
lifetime. No new production table, grants, or public challenge issuer.

The actual P-256 verifier now runs in a fresh Node process for each
attempt and reconstructs the signed transcript solely from PostgreSQL.
The private key remains with the fixture's simulated device. The child
receives only challenge ID, nonce, SPKI and signature via stdin; it uses
a synthetic trusted actor/entity and ignores any supplied authorization
flag. Missing material, unknown challenge, wrong nonce/signature/key,
and post-revocation replay are denied. Valid proof commits once, retries
return the existing receipt, and old generation cannot regain authority.
Check immutable material and lack of untrusted grants.

The existing full chain remains required, including previous enrollment,
rotation key history and reservation concurrency. This is a fixture
experiment, not a production runtime or complete conversion of the
other synthetic writers. Actual authenticated operator/session binding,
expiry boundary/concurrent issuance tests, least-privilege runtime
permissions and the later-generation signed receiver remain gates.

## Issuance contention and expiration under lock

The full enrollment bridge now also checks rollback of challenge/material
insertion and simultaneous issuance of the identical approved request,
challenge and nonce. The actual blocker is identified using pg_blocking_pids;
only one pair commits and the duplicate fails with SQLSTATE 23505. This
is duplicate issuance prevention, not a production issuance API or an
idempotent issuance response contract.

Verify an actual signature at expiry minus one millisecond and at expiry.
For a fresh challenge whose approval lasts longer, hold the device lock,
start the existing verified consume writer, observe its exact blocker
while the challenge is still valid, and release only after database-clock
expiration. Expect SQLSTATE 23514 and complete rollback of authority,
receipt and consumption; a retry and a fresh cryptographic verifier deny.
No reservation or commercial write remains. No change to writers,
constraints or timeout policy. A production issuer/session and real
principal remain open, as do independent-request issuance and load tests.
