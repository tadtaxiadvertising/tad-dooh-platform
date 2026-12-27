# Player signed receipt delivery rehearsal

Unwired browser candidate connects the existing nonextractable P-256
IndexedDB identity to the immutable individual event queue. An independently
approved expected fingerprint and scope are required; ordinary delivery
never creates or replaces a key. On nonempty batches, serialize exactly
once, hash UTF-8 bytes, sign the existing TAD-POP-SIGNED-RECEIPT-V1
transcript using WebCrypto P1363 and send the exact body with proof. Fresh
delivery signature does not change capture time, event UUID or generation.
Existing receipt validation and transactional local cleanup remain intact.
No credential or proof is persisted alongside the queue.

A separate loopback HTTP rehearsal reuses the previously verified recovery
fixture with the actual first-generation signed receiver and PostgreSQL
adapter, real persistent Chromium profile and synthetic independently
approved binding. Missing identity/wrong fingerprint must make zero
requests; invalid signature and modified raw body fail without writes.
Dropped committed responses, browser restart and all malformed response
cases retain events until an exact committed replay; partial conflict,
revocation and key loss preserve remaining rows and legacy queue.
The fixture parses exact single proof headers only; not a production
controller, enrollment API, session or real TLS deployment.

No changes to legacy player, existing storage, delivery or API production
routes. No deployment, grants or migration. Rotated key persistence and
approved scope acquisition, real HTTP endpoint, TLS/clock skew/rate limits,
service worker exclusion, expiry under receipt locks, reconciliation of
old generations and all production permissions remain gates. At 10x,
benchmark IndexedDB key inspection and signing overhead, bounded batches
and transport backpressure. Do not regenerate keys or discard queued
events to recover from missing identity.
