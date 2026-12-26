# First-key proof purpose separation

Unwired candidate. Preserve the existing TAD-DEVICE-POSSESSION-V1 rotation
wire transcript and introduce TAD-DEVICE-FIRST-KEY-V1 with an immutable
approval UUID in place of challenge ID and generation. Before first enrollment
there is no existing authority generation. Both use the same canonical
P-256 signature, key fingerprint and lifetime validation. The caller must
select the operation on the server and use the already authorized immutable
approval and expected fingerprint, not a client-selected purpose or trusted
digest. The first-key proof is not evidence of physical enrollment on its own.
Also enforce canonical bigint generation round-trip (including rejecting a
signed generation with trailing newline). No change to valid rotation bytes.

The independent Node Web Crypto regression proves both purposes, cross-purpose
rejection in both directions with the same key and shared binding fields,
approval and context tampering, fingerprint mismatch, expiry and signed
noncanonical generation. This does not integrate pending #1090 SQL yet.
Its approval transaction must eventually bind this transcript and consume
it under the same authority and permission boundary. No runtime wiring,
new endpoints, key grants, actual Auth, issuer, migration or deployment.
