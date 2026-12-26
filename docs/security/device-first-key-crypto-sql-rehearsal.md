# First-key crypto-to-SQL bridge rehearsal

Disposable integration after #1090/#1091. The existing first-key signature
verifier and enrollment SQL writer execute together with a synthetic
preapproved P-256 fingerprint. Immutable persisted nonce and issued time
let a fresh Node process reconstruct the transcript after the issuing
process boundary. The caller cannot supply an authorized fingerprint,
actor or trusted verification decision. Parameterized psql literals bind
the verified transcript to the existing SQL writer. Rejected signature,
rotation-purpose proof, changed nonce, cross-approval replay, owner ABA and
revoked replay must leave authority and receipt history intact. Valid
first enrollment commits once; repeated verification acknowledges its receipt.

No production adapter or migration. The process uses a privileged fixture
principal and synthetic administrator and operator approval. No physical
trust, actual session, real device authorization, issuance or recovery
is established. Persisted challenge data is immutable but the underlying
first-key fixture SQL entry point still trusts its caller's verification;
restrict alternate mutation paths and test actual grants and RLS before
production. Approval issuance, device locking across actual writers,
durable schema, rate limits, expiration and retention policy, key recovery,
physical Android and backup/restore are separate release gates.
