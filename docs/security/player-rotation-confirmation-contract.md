# Player rotation confirmation and recovery contract (proposed)

Follow-up to #1116 and #377. This is a design gate, not an implemented
endpoint, permission grant, migration or release authorization.

## Evidence and gap

- device-key-storage.candidate.ts stages immutable keys by request UUID,
  device row and source generation, and loads a matching fingerprint.
- device-authority-rotation-receipts.contract.sql commits the authority
  CAS and receipt together. COMMITTED_NEW / COMMITTED_REPLAY are status
  acknowledgments; neither authenticates a client or identifies the
  approved playback key by itself.
- device-playback-rotation-key-history.contract.sql derives a rotated
  playback key from the matching receipt, approval and consumed proof.
- playback-signed-delivery.candidate.ts currently loads the first key.
  Do not route a rotated generation through that loader.
- The existing individual receipt candidate deletes only exact acknowledged
  events in the sent scope. A rotation receipt is never a playback ACK.

## Proposed confirmation boundary

The future server adapter must authenticate the caller and authorize the
device/owner/request on each request, including recovery after a lost
response. Read committed current operational authority and immutable
receipt, approval, consumed challenge and fingerprint reservation in one
consistent database snapshot. A bare authority rotation or status-only
receipt must not qualify. A response is valid only after commit. The
server remains the authority: local storage and response shape are not
authentication.

For the next isolated fixture, use an explicitly versioned synthetic
confirmation envelope with request UUID, immutable device row UUID,
approved owner binding, source generation, committed generation, approved
public-key fingerprint and outcome COMMITTED_NEW or COMMITTED_REPLAY.
This is a proposed projection, not an existing wire protocol. Bind every
field to independently authorized expected request state; never let the
response select an arbitrary local key. Require canonical positive
bigint strings and committed generation = source + 1 within PostgreSQL
bigint bounds. Reject malformed, missing, unknown, mismatched, stale,
revoked and nonoperational bindings. Do not store tokens, raw challenges,
private key exports or credentials in the confirmation record.

## Recovery and local state

Keep the existing first key and staged records. Confirmed binding records,
if implemented, are immutable and written atomically with a monotonic
local selection pointer. Use a single IndexedDB transaction and compare
the previous pointer against the exact expected source generation and
device. Never regress the pointer, replace an approved fingerprint or
write on an unconfirmed response. Exact replay is a no-op; conflicting
replay fails closed. Recover the same staged key using request, device,
source generation and fingerprint. A missing key requires authorized
recovery; never silently regenerate it. A server commit without a local
commit is recoverable through a fresh authenticated lookup. A local
confirmation is historical evidence, not proof of current remote
authority. Do not authorize a new live signing session from stale cache
alone; offline capture retains its original immutable generation scope.

No event is deleted, rewritten, reclassified or moved between queues by
confirmation or rotation. Keep both generation queues and legacy queue.
A later delivery adapter must explicitly choose the confirmed generation
key and sign the original scoped events; stale generation events need
an independently approved reconciliation protocol. No positive financial
recognition follows from a rotation receipt.

## Acceptance matrix (not yet executed)

| Scenario | Required result |
| --- | --- |
| Approved commit, matching staged key | Select exact new binding once |
| Lost response after server commit | Authenticated replay recovers identical binding |
| Crash before/after local commit | Old or new complete pointer, never partial state |
| Concurrent tabs same confirmation | One write, exact replay no-op |
| Concurrent conflicting or older confirmation | Reject without pointer regression |
| Wrong request, owner, device, generation or fingerprint | Reject; no local mutation |
| Status-only, malformed, expired first-use or revoked authority | Deny; no activation |
| Missing staged key after valid remote commit | Recovery required; no generation or replacement |
| Offline, timeout, HTTP error or untrusted response | No activation; preserve queues |
| All failure and success paths | Byte-equivalent retained old/new/legacy event records |
| New proof and stale proof | New key verifies only for approved scope; server rejects stale scope |

Run real Chromium persistent-profile and two-tab tests with synthetic keys,
plus independent PostgreSQL transactions for commit/replay/revocation.
Exercise actual failure injection at transaction completion and restart.
A future HTTP adapter requires independent auth, ownership, origin,
no redirect/cache, strict response schema and commit-before-response
tests. No production integration until those gates and release holds pass.

## 10x and release constraints

Bound outstanding requests and confirmed metadata per device; measure
storage and contention with representative devices and backlog. Retire
keys only through explicit policy after verified reconciliation; never
use a quota cleanup to discard queued events. Maintain indexed lookup by
device/request and generation; no full-history scan in the hot path.
The first implementation should be an unwired fixture and must leave
existing player delivery, production SQL and financial writers unchanged.
