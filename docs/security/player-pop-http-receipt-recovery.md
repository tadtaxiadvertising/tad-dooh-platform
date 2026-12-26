# HTTP durable receipt recovery rehearsal

Connect the existing candidate IndexedDB store and Prisma receipt adapter
through a real loopback HTTP exchange using Chromium. The delivery
coordinator retains the sent snapshot, rejects non-success/redirect/non-JSON
responses, limits response decoding to 1 MiB, and calls exact local
acknowledgment only after a fully parsed positive envelope. A caller-provided
exchange is the trust boundary: it must use the authenticated intended API,
reject redirects, disable caching and supply bounded network timeouts.
This candidate does not establish those properties itself or issue credentials.

The disposable server maps a randomly generated fixture-only bearer to a
fixed scope, never trusts authority fields in the request. PostgreSQL runs
with no network and a local socket, seeded reduced schema. The server
deliberately destroys the response after the actual adapter commit; the
browser retains the events, restarts, and replays the same IDs. Invalid
HTTP status even with correct body, malformed/oversized body and mismatched
receipt must retain all rows. Exact retry clears only acknowledged rows;
conflicting IDs remain pending. Revocation prevents subsequent receipt.
Assert zero commercial playback rows and unchanged legacy queue.

No production routes, actual device credential verification, secure
production origin, grants, migration, capture or billing changes.
Fixture authentication is not real device authentication. Future adapter
must supply scope from verified credentials and enforce request quotas.
Conflict starvation, backlog scheduling, old generation reconciliation,
physical Android storage and 10x load certification remain open.

## Transport retry characterization

Run 52019424377 passed general CI and Docker but failed the dedicated
assertion that the last dropped response must be RECEIVED_NEW. The local
queue and database count assertions had already passed; the last response
was RECEIVED_REPLAY. A transparent transport retry is a hypothesis, not
an established browser implementation detail. The fixture now records
all committed dropped exchanges. It requires one initial NEW result,
exact original request and receipt fields on every exchange, REPLAY on
all subsequent exchanges, unchanged queue and exact database counts.
Each later response fault must reach the committed adapter and return
only replay statuses internally before local rejection is checked.
No change to the player coordinator, API, storage or acceptance criteria.
