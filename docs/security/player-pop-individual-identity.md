# Individual playback identity candidate (#377, #1099)

The current legacy queue uses content-derived keys and an aggregate ACK.
Changing that store to UUID rows while the old sender is active could allow
an aggregate response to delete events without a matching durable receipt.

The unwired candidate uses a separate IndexedDB database and compound
(deviceRowId,eventId) key, matching the #1099 SQL receipt scope. Generate
a UUID once per capture, keep it for failed local write retries, and use
committed add rather than overwrite. Exact repeated persistence is allowed;
changed fields under the same ID fail closed. Distinct identical-content
captures remain distinct. Read by device row/generation, at most 200,
with stored identity validation. Never rebind a pending event to a new
generation. No credentials are stored by this module.

The real Chromium persistent-profile rehearsal checks concurrent local
retries, collisions, abort before commit and recovery, separate authority
generations, complete browser restart, and isolation from legacy ACK cleanup.
No legacy record is copied, rewritten or deleted by the candidate.
The test deletes only its own synthetic legacy row via the legacy helper.

Scope is trusted input only in this experiment, not a verified identity.
No actual player capture or transport wiring, no receipt ACK deletion,
no historical migration, no dual writing. The current runtime queue and
rollback fingerprints remain unchanged. Before cutover: authenticated
authority source, durable per-event receipt endpoint and exact receipt
validation, recovery of earlier generations, legacy reconciliation without
inventing event identities, explicit handoff/rollback policy, storage limits
and retention, Android secure-origin and restart validation. A storage failure
must remain visible to the actual capture caller; no claim of crash-proof
persistence before local commit. No production changes.
