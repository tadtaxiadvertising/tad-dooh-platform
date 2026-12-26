# Player device key persistence candidate (#233)

Unwired candidate; no automatic enrollment, key replacement, signing endpoint
or production storage migration. Uses a separate IndexedDB identity database
with a non-extractable P-256 private CryptoKey and public SPKI fingerprint.
First-key preparation requires an explicit authorized ceremony; it uses add
rather than put and awaits transaction completion. Ordinary reconnect uses
loadDeviceKey with an independently trusted expected fingerprint. Missing
identity returns null; mismatched/corrupt/unavailable storage fails closed.
Neither path deletes, resets or acknowledges playback/GPS history.

The Chromium rehearsal uses a temporary profile, loopback origin, blocked
external requests and real storage helper. It verifies two concurrent first-key
preparations have one winner, a full browser restart, signing interoperability
with Node crypto, denied private-key export, mismatch and duplicate rejection,
and preservation of an actual synthetic queued playback when identity is lost.
It is independent of the pending server proof PR #1085; it verifies P-256
interoperability, not the full challenge protocol. No actual Android hardware
attestation, persistence guarantee against OS eviction, or protection against
malicious same-origin code. A non-extractable CryptoKey can still sign from
that origin. Require independently authenticated first-key trust and recovery,
actual Android WebView tests, challenge consumption, approval and generation
binding, secure contexts, CSP/XSS controls and historical event reconciliation
before any runtime wiring. Do not infer proof of enrollment from local storage.
No production data, secrets or API operations.
