# Device possession proof candidate (#233)

Unwired verifier, not an enrollment endpoint or issuer. A server-generated
32-byte random challenge must bind the already approved public key fingerprint,
device UUID, authenticated actor, driver, generation, nonce and expiry. The
domain-separated ordered JSON array has a single explicit encoding; generations
are canonical decimal strings, not JS floating-point numbers. P-256 SPKI and
fixed 64-byte IEEE P1363 signatures match Web Crypto ECDSA SHA-256. The challenge
has a maximum five-minute lifetime. The expected fingerprint must come from
trusted persisted approval, never from the request. Node Web Crypto interoperability
is tested with a non-extractable private key; this is not physical hardware
attestation or proof that a browser's origin is uncompromised.

Signature verification is not single-use consumption. The same proof may
verify repeatedly until expiry. The approved challenge must be locked and
consumed atomically with generation CAS and the immutable rotation receipt,
with fresh classified actor and hardware authorization. A caller-supplied
nonce, first-contact public key, public hardware identifier, or offline
license cannot authorize enrollment. Establish first-key trust through a
reviewed physical/operator ceremony. Do not sign or log real keys, tokens,
or raw challenges. Preserve queues when keys rotate or a device is revoked.

No route, schema, client, key storage, signing service, or production grant
is introduced. Verify browser IndexedDB CryptoKey persistence, restart,
origin isolation, secure-context availability, Android WebView compatibility,
key loss recovery, revocation races, rate limits, and 10x load before any
deployment. Use existing actor and receipt contracts; do not replace them.
