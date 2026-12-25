# Player PoP storage compatibility and recovery

Status: source-level preflight and operator runbook; not an automated deployment
gate or authorization. Related #1073, #1074, #379, #377.

## Verified evidence

Chromium rehearsal 51833309359 on PR #1074 verified that legacy and v2 keys
coexist and the new helper removes exactly acknowledged records. Legacy ACK
can resolve without removing v2 records, or abort when a conflicting legacy
record exists. Forward recovery with the compatible helper drained the
synthetic fixture. This is NOT certification of an old binary, actual server
ACKs, financial reconciliation, service worker transitions or a physical tablet.

## Before release or rollback

1. Identify the immutable candidate commit and its built image/bundle digest
   in the restricted release record. Confirm the target origin and deployed
   version; do not infer them from main or a mutable tag.
2. From a trusted full-history checkout of this runbook revision, run:
   `node scripts/player-pop-rollback-preflight.cjs FULL_COMMIT_SHA`.
   A nonzero exit blocks use as a rollback candidate. Never bypass the check
   by clearing or rekeying IndexedDB, editing the allowlist without new evidence,
   or treating a missing history as success.
3. A zero exit means ONLY the two reviewed source blobs match. Independently
   bind the artifact to that revision; verify full CI, security, API compatibility,
   build provenance and a private staging canary on the same origin/profile.
   No command here starts a deployment. The tool is advisory until a separately
   approved deployment gate enforces it.
4. For a change to the reviewed source files, rerun and extend the real
   IndexedDB rehearsal, unit tests, full CI and mixed-version/rollback tests.
   Review the new hashes independently. Do not whitelist an old binary.

## Incident response

Prefer a forward fix or a narrowly backported build that retains compatible
storage and queue logic plus all current security controls. Do not blindly
revert to a pre-#1073 build, replace the origin/profile, delete the database,
clear site data, reset tablets, or discard rejected/old proofs.

Keep downloaded media, playback policy, queued records and original event
identity intact. Use an authorized canary, record aggregate pending counts
without payloads or credentials, and verify that only valid server
acknowledgements cause committed deletions. Stop rollout on missing/ambiguous
ACKs, unexplained drops, duplicate financial effects, loss of offline playback
or failed authorization. A compatible reader is not permission to replay stale
or unauthorized events as billable impressions.

Before wider rollout: verify reload, browser/OS restart, service-worker
activation and cached old JS, mixed clients, lost/partial ACK, reconnect after
extended outage, revoked/rebound device behavior, and reconciliation of
pending/rejected/accepted events. Keep ambiguous proofs recoverable and
unbilled. Measure queue age, backlog, retry rate and drain capacity at 10x
without logging raw device identities, locations, credentials or PoP payloads.
No current production state or deployment is asserted by this runbook.
