# Playback credential issuance contract

Status: design contract only. Not a production migration, issuer, endpoint, key configuration, or authorization change.

## Evidence and boundary

The current proof-of-possession work is deliberately isolated:

- `PlaybackCredentialGrantCandidate` reads `fixture_pop_credential_challenge` and calls fixture-only SQL functions.
- `device-pop-credential-grant.contract.sql` explicitly refuses databases other than the disposable local fixture.
- `PlaybackDeviceCredentialCandidate` verifies RS256 tokens with issuer/audience supplied by trusted configuration, but it is not wired to a production guard or issuer.
- `device_credential_authority`, the signed-current-key view, and related lifecycle contracts are documented as candidates/fixtures, not deployed authorization infrastructure.
- The current `DeviceTokenGuard` remains the legacy `DEVICE_AUTH` path. The playback telemetry route still validates `X-Tablet-Key`.

Therefore no production JWT issuance can be safely enabled until the authority and current-key binding have a reviewed, deployed, least-privilege source of truth. Fixture tables must never be promoted by renaming or copied into production.

## Required durable issuance record

The production design must add an append-only issuance record, separate from the challenge and from the signing key. The exact physical schema is subject to restored-production-schema review; the logical record must contain:

- immutable issuance ID and unique challenge ID;
- device row UUID, hardware identity, owner/driver, generation and current P-256 key fingerprint;
- unique JWT `jti`;
- fixed issuer, audience, purpose/type, `kid`, `iat`, `nbf`, and `exp`;
- creation/authorization timestamp and issuance state sufficient to distinguish authorized from denied/revoked;
- immutable audit metadata that contains no private key, bearer token, raw challenge proof, or signing secret.

Constraints: one issuance per challenge; one issuance per `jti`; positive generation; bounded lifetime (maximum 300 seconds); `exp > iat`; immutable claims after authorization. Foreign keys must preserve security history and must not cascade-delete it with a device.

Do not persist the raw bearer JWT. Persist the exact claims and signing-key version instead. RS256 (RSASSA-PKCS1-v1_5) signatures are deterministic for identical header and payload, so a retry can reconstruct the same token only if the original `kid`, signing key version, and every claim including `iat`/`exp` are fixed and retained for the full token/retry window. This assumption must be proven with a byte-for-byte regression test against the pinned `jsonwebtoken` runtime before relying on it. Never silently sign a retry with a different key or new timestamps.

## Transaction and retry protocol

Use a single documented lock order shared by enrollment, rotation, suspension, reassignment, revocation, challenge consumption and issuance:

1. lock device row;
2. lock current credential authority;
3. lock/consume the exact challenge;
4. lock and verify the immutable current-key binding;
5. insert the issuance record under unique challenge and `jti` constraints.

The transaction must recheck device operational status, owner, hardware ID, authority generation/revocation, exact fingerprint, challenge expiry, and proof verification binding before commit. Cryptographic verification is performed by trusted server code over the server-loaded challenge; SQL parameters are not accepted as claimed verifier output from an untrusted caller.

After commit, the signer loads the immutable issuance record and signs only its stored claims using the exact private-key version selected by `kid`. A retry for the same challenge returns the same deterministic token; it must not create another `jti`, extend expiry, or mint a second credential. If authority has since been revoked or generation changed, do not return a token. Do not consume a challenge and then require a new unrelated challenge merely because the HTTP response was lost.

Signing failure after authorization is recoverable by retrying the same issuance record. A failure before the transaction commits leaves no issuance. A response lost after signing is recovered by reconstructing the identical token from the same immutable record and key version. Key retirement must retain old signer material until all associated credentials and retry windows expire; key compromise is a separate emergency revocation path.

## Verification and request authorization

The production verifier must enforce:

- RS256 only; trusted configured issuer, audience and key set; bounded token size;
- exact `DEVICE_POP_AUTH_V1` purpose, device row UUID, hardware ID, owner, canonical decimal generation, fingerprint, `jti`, `iat`, `nbf`, `exp`, and maximum 300-second TTL;
- current, non-revoked authority and current key fingerprint, with indexed lookups and fail-closed database errors;
- unique issuance existence and non-revoked state for `jti`;
- no fallback from malformed/missing PoP credentials to `X-Tablet-Key` within the new protocol.

A guard lookup alone is not sufficient for race-sensitive playback writes. The canonical playback transaction must recheck device/owner/generation/key/`jti` authority under the shared lock order before committing. Suspension, owner change, device reassignment, key rotation, or revocation must fence old credentials atomically. Reactivation must never resurrect a previous generation.

## Compatibility and offline invariants

- Keep legacy `DEVICE_AUTH` and `X-Tablet-Key` behavior unchanged while the new path is isolated and disabled.
- Introduce explicit, server-controlled protocol selection only after both paths have tests and rollout/rollback criteria. Never infer protocol from a failed token or silently downgrade.
- Do not delete, rewrite, or acknowledge local playback/GPS queues during credential expiry, denial, renewal, network failure, or server uncertainty.
- A tablet may continue local playback and retain signed evidence while offline. On reconnect it obtains a valid credential before uploading; queued evidence remains durable until the server confirms its idempotent receipt.
- Credential revocation stops future server authorization; it does not delete retained evidence or retroactively attribute events to a new owner.

## Required tests before production wiring

Use actual PostgreSQL, real WebCrypto non-extractable P-256 device keys, the actual API runtime and the pinned JWT library:

1. first issuance, exact retry, concurrent duplicate challenge and byte-identical JWT result;
2. process/HTTP failure after DB commit, after signing and before acknowledgement;
3. changed signature, SPKI, challenge, nonce, purpose, hardware, owner, generation and fingerprint;
4. challenge expiry while waiting for locks; expiry and authority change during issuance;
5. revoked `jti`, revoked authority, changed generation, device suspension/reactivation, owner A→B→A and key rotation;
6. signer unavailable, unknown `kid`, retired key and emergency key compromise;
7. old JWT and old tablet-key compatibility during staged rollout, with no downgrade;
8. offline queue persistence through expiry, failed renewal, lost ACK and reconnect;
9. authorization recheck in the same transaction as canonical playback write;
10. indexed query plan and concurrency/load rehearsal at 10x expected active devices/events.

Tests must assert no extra issuance, no second `jti`, no financial/playback side effect on denied requests, and no lost offline event.

## Staged implementation gates

1. **Discovery/rehearsal:** restore a sanitized production schema into an isolated environment; inventory every device lifecycle writer and actual DB principal. Prove the authority/current-key schema and migration history. No live writes.
2. **Expand:** add additive authority/current-key/issuance structures and narrowly scoped server-only database functions/permissions. No automatic enrollment and no production issuer route.
3. **Migrate:** explicitly enroll eligible devices through an authorized process; reconcile owner, status, generation and key binding. Preserve old credentials and all queued evidence. Rehearse rollback and partial failure.
4. **Shadow:** verify candidate credentials without granting playback authorization; compare decisions and measure query cost.
5. **Canary:** enable explicit protocol selection for a small authorized cohort with a kill switch and tested legacy rollback. Do not downgrade on authentication failure.
6. **Contract:** remove legacy authorization only after fleet coverage, offline reconnect, revocation, rollback and operational evidence meet release criteria.

## Non-goals

This contract does not authorize a production migration, secret generation/storage, issuer endpoint, player renewal, guard wiring, route cutover, Supabase mutation, device enrollment, or financial/playback promotion. Those require separate reviewed work cards and CI evidence.
