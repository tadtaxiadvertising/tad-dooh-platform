# Session continuity prerequisite for AUTH-015

Status: isolated candidate; no runtime wiring or permission release.

## Evidence

At main 1278fdc, AuthService.login and exchangeOAuth return renewed access
and refresh credentials after checking only the presence of both strings.
Neither verifies that renewed subject, session_id, role, entity and registration
correlation match the authorization decision. OAuth accepts a refresh token
from the caller. Both paths use the shared anon client for session operations,
although SupabaseService.createIsolatedAnonClient already exists.

This is a source-level authorization continuity gap, not evidence of a real
cross-account incident. An unrelated refresh token may already grant its holder
access; do not claim a new privilege escalation from token possession alone.

## Candidate

verified-session-renewal.candidate.ts creates a separate stateless anon client
for each invocation. It requires an independently authorized expected subject,
role, entity and any registration correlation. The original access token must
still be valid, have the expected subject/session shape and be verified by
the provider, whose current metadata must match the authorized decision.
The original token role may predate a legitimate metadata update.

Refresh is invoked once. Both response user objects, decoded renewed JWT
claims, session_id continuity and a fresh provider getUser on the returned
access token must agree with the expected authorization. Pending driver
markers, wrong subject/role/entity, missing or changed registration correlation,
and dependency failures cannot release credentials. Decoded claims correlate
the provider evidence, never authenticate independently. No metadata update,
business record creation, route registration or registry migration.

## Boundaries and acceptance

- This helper is only for an immediate post-login/OAuth renewal while the
  original access token remains valid, not general expired-token renewal.
- A mismatched caller refresh token may be rotated by the provider before
  the mismatch is detected. Deny the result; do not claim atomic cancellation,
  automatic revocation or safe replay of the rotated credential.
- No positive ownership decision is made here: current business state,
  classification, committed advertiser/driver receipts and per-operation
  authorization remain the caller's responsibility.
- Validate real SDK response user shape, is_anonymous and session_id
  continuity, provider token rotation semantics and metadata propagation in
  non-production staging before wiring. SDK mocks cannot certify those.
- Integrate using isolated clients at the original login and OAuth entry
  points as well, not just the renewal helper. Recheck current business
  authorization before issuing credentials; adapt existing integration
  fixtures without weakening their assertions. No global refresh endpoint.
- Measure provider calls and P95/P99 under concurrent logins; avoid shared
  client state and blind retries after ambiguous token rotation. Do not log
  access or refresh tokens, provider payloads or private user fields.

No production data, credentials, roles or schema are modified by this PR.
