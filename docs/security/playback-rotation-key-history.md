# Rotation key history and current authority rehearsal

The first-generation signed receipt candidate remains restricted to
generation 1. This experiment derives historical keys for later
generations from an exact immutable rotation receipt, matching approved
device/driver/actor/request hash and expected generation, and the consumed
possession challenge whose transcript matches that approval. Approval
alone, unconsumed challenge, and an older or bare rotation receipt cannot
authorize playback. Current authority must also match generation/driver,
be unrevoked, and reference an operational device. Ambiguous fingerprints
shared across devices are denied at read time; atomic global uniqueness
across all future writers remains a deployment blocker, not a guarantee
provided by this view.

Reuse the verified enrollment bridge and real WebCrypto possession verifier.
A separate explicitly approved new key is proved for generation 3 after
lifecycle revocation, committed with receipt and challenge consumption to
generation 4. Forced rollback and independent-session invisibility are
tested. Replay produces no extra receipt. The old historical fingerprint
remains intact. A bare classified-admin rotation to generation 5 without
consumed proof does not acquire a current playback key, and old rotation
replay is denied. No new commercial writes.

Views are fixture-only and have no client/runtime grants. Do not deploy
these views or broaden SignedPlaybackReceiptCandidate yet: atomic
cross-device fingerprint reservation, durable server challenge material
and actual operator authorization, and transactional receiver fencing
must be proven. No migration, production activation or billing changes.
At 10x, review indexed join/query plan and uniqueness enforcement rather
than relying on the historical anti-join for production throughput.
