# Signed first-generation playback receipt candidate

Evidence: device_credential_authority records generation/driver, not a
current key fingerprint. The first-key receipt experiment records a
fingerprint but rotation receipt does not. Never infer current key from
caller material or use an old first-key receipt for later generations.

This additive candidate is restricted to generation 1. An immutable
server binding, unique fingerprint and device, must be committed by the
future trusted enrollment writer in the same transaction as authority
and first-key receipt. The fixture seeds the binding explicitly; this
does not implement or certify enrollment. A final schema review should
avoid duplicating the first-key receipt if that table can supply this
immutable binding directly. No automatic association, migration or grant.

The signed receipt adapter accepts only canonical P-256 SPKI/signature,
a 60-second issuance window and exact bounded raw UTF-8 JSON body signed
under TAD-POP-SIGNED-RECEIPT-V1 with device UUID, generation and SHA-256
body digest. Driver and hardware come from server rows. The existing
receipt writer rechecks current scope under transaction locks. This
relies on the previously rehearsed monotonic lifecycle fence; the
reduced fixture does not install the full production lifecycle chain.
Exact request replay within the window is intentionally allowed for
idempotent receipts only. It is not nonce consumption or general session
issuance. Rate limits, request-body limits before allocation, TLS, strict
header parsing, browser signing, trusted enrollment/rotation atomicity,
actual runtime principal and 10x load remain release gates.

Real WebCrypto nonextractable keys + actual Prisma + isolated PG:
wrong/missing binding, reused fingerprint, mutation, wrong generation,
expired/future time, changed body, invalid encoding, wrong purpose,
cross-hardware, exact new/replay, revoked and later-generation deny,
zero commercial playback rows. No registered HTTP endpoint, production
permissions, Supabase change, or financial promotion.
