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

## Read-failure recovery review (#1094)

Exact reviewed queue blob: `f12ccc729f7ea6bf432c0de6abce50e5c2ddd87e`.
The storage blob remains `f31e8f6fc946d555cf9ed717df0c7669c26b8509`. PR #1094 head
`f26b38b542c7debdc75031615e66a2ca7b7e92c7` and merge
`7c8793561f6ba50c178871b6666613ae0e1414c2` have those same source blobs.

- Dedicated Chromium [51977630851](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51977630851):
  mixed storage and read-failure containment markers PASS. Injected read
  failures preserve three events and send zero HTTP requests; recovery drains
  two then one against synthetic ACKs.
- Quality [51977653315](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51977653315)
  and Docker [51977653294](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51977653294): success on reviewed head.
- The former reviewed queue blob `356f14dd3a8ffd4ad363e05d8f05e91e724d8d5a` is now
  explicitly retired because it could interpret read failure as an empty queue.
  Do not select it as rollback. This retirement is operational policy, not
  a claim that its storage format is incompatible.
- The refreshed preflight still returns deploymentAuthorized:false and
  rejects unreviewed sources. Re-run both browser rehearsals and immutable
  fixture image evidence for the new revision. The image receipt is not
  a production registry digest or deployed artifact.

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
