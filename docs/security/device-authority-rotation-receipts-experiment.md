# Device authority rotation receipt experiment (#233)

Fixture-only follow-up to #1081. The transaction binds an approved request to
a device row, driver, actor, request fingerprint, expected generation and
expiration. The approval is inserted by the test principal; this is not real
authentication or authorization. No token or refresh secret is issued.

The device row is locked first, followed by approval and authority. The
generation CAS and immutable receipt commit together. An exact retry returns
COMMITTED_REPLAY only while the same generation and owner remain active.
This is a receipt acknowledgement, not authorization to mint a replacement
JWT. A stale, altered, revoked or cross-owner request is denied. Receipt
recovery after challenge expiry is deliberately limited to an already
committed current generation; a real adapter must independently authenticate
and authorize the actor on every invocation. First use must not be expired.
The synthetic concurrent test observes a real wait on a database lock and
checks one mutation, one receipt and a replay, followed by revocation.

Open gates: real classified actor and hardware proof, immutable authorized
approval writer, scoped issuer and renewal with no raw secrets in receipts,
least-privilege grants, verified actual database principal, integration with
all device and driver writers, lock ordering across driver/device locks,
revocation versus critical writes, credential TTL/key lifecycle, offline
proof attribution, and financial reconciliation. The fixture runs as its
privileged test principal; no runtime grant is made. Do not apply this SQL
to production. No production schema, API or player changes.
