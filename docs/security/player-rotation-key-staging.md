# Player rotation key staging candidate

The single first-key slot must not be overwritten during rotation. Extend
the existing version-1 IndexedDB identity store with add-only records
addressed by an explicitly selected rotation request UUID. Snapshot and
bind the exact device row and source generation; reject malformed scope
and exhausted generation. Stage a nonextractable P-256 key before approval
of its fingerprint. Preparation returns only its public descriptor;
read-only recovery returns that same descriptor after restart. Loading
the signing handle requires matching request, device, source generation
and independently approved fingerprint. None of these operations grants
authority, activates the candidate, changes the first-key slot, or
rewrites the queue. Missing records never cause implicit regeneration.

Real Chromium fixture: first enrollment remains tested; two tabs contend
for the same staged request, exactly one add succeeds; duplicate retry,
wrong scope and fingerprint fail. Browser restart preserves both keys,
new proof verifies with staged public key and not initial key; private
key export fails. Legacy queue and both individual generation queues
remain identical before/after staging and simulated identity loss.

This is local preparation only, not the production rotation ceremony or
activation protocol. Persisted server confirmation/recovery, authenticated
approval, signing with the confirmed new generation, missing identity
policy, old-key retirement and storage bounds remain gates. A trusted
operator must not silently regenerate a missing staged key for an already
approved request. At 10x, enforce bounded outstanding staging requests and
a safe retention policy before production; never discard queued events.
No database version change, production route, migration or deployment.
