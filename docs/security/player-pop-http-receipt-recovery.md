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
