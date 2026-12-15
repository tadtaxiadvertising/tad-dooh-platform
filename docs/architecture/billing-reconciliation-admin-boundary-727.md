# Administrative reconciliation boundary — #727

Status: proposed design, not an enabled endpoint, deployment or migration.
Evidence baseline: main 7240714a60b40e7d0233b3b77c52cbc8d382f672, PR #905 CI 49642777089 (13 jobs successful).

## Existing authority and gap

- `app.module.ts` registers SupabaseAuthGuard, RolesGuard, AdvertiserAccountStatusGuard and ThrottlerGuard globally, in that order.
- `finance.controller.ts` uses class-level `@Roles(UserRole.ADMIN)`. RolesGuard consumes the authenticated request role, supports handler overrides, and bypasses public routes.
- `supabase-auth.guard.ts` accepts verified local Supabase JWT app_metadata, has a bounded 10-second session cache, and uses Auth getUser(token) for network fallback. The development bypass is explicitly configurable. A cached or locally verified ADMIN claim alone does not prove current authority for a sensitive reconciliation.
- `auth.types.ts` exposes id, email, role, entityId and optional sub; no trusted reconciliation scope or freshness marker. Do not infer operator identity from email, entityId, body, arbitrary header or PostgreSQL shared pool session_user. The Prisma User table is not proven to be an authoritative mapping for Supabase user IDs.
- #905 proves distinct database logins, a restricted NOLOGIN function owner and separate ingestion capability in a disposable database. It does not prove Supabase Auth or a shared NestJS pool authorization model. The owner/superuser remains trusted.

## Decision

Reuse existing authentication and ADMIN RBAC, plus a dedicated sensitive-operation check and current durable operator-to-advertiser grant. Do not create one database login per TAD administrator. Prefer a separate narrow server-only database capability for reconciliation rather than granting broad DML or general helper execution to the existing API role. Evaluate RLS, actual runtime role grants and non-exposed schema before choosing the concrete database interface. No new microservice.

Fresh server authentication is required on every confirmation, including replay. Reuse existing SDK getUser(token) with an explicit request bearer; require exact identity match with the already verified principal and current server app_metadata ADMIN. Reject missing/malformed identities, pairing/service/legacy driver or advertiser tokens, stale role, development bypass and authentication failures. No fallback to cached claims or user_metadata. A successful getUser call is not a distributed transaction with authorization; strict session revocation guarantees require a verified current session check and a durable scope/revocation fence in PostgreSQL. Define and test that contract before activation. Do not introduce a new Supabase API without version and integration verification.

References reviewed 2026-12-15:
- https://supabase.com/docs/reference/javascript/auth-getuser
- https://supabase.com/docs/guides/auth/sessions
- https://supabase.com/docs/guides/auth/managing-user-data
- https://supabase.com/docs/guides/auth/server-side/advanced-guide

## Proposed request contract (not exposed)

POST /finance/advertiser/invoice/:invoiceId/delivery/reconcile
ADMIN only, private. Validate canonical UUID invoice and advertiser IDs, integer attempt 1–3, bounded evidence reference (opaque identifier, no controls), reject unknown fields. No operator ID, role, status, provider result, timestamps or arbitrary URLs from the client. Do not accept a free-text assertion as evidence. Resolve operator from verified identity; require explicit current grant for advertiser even when global role is ADMIN. A read/list flow needs equivalent scope filtering. Do not use customer PII for correlation.

Use a short transaction with consistent lock order: scope, invoice ownership, verified evidence/attempt, delivery. Reject unavailable or foreign invoices before evidence lookup, so a caller cannot distinguish evidence existence across advertisers. Verify grant and its revocation under lock, check invoice/attempt/correlation, positive independently validated evidence, UNCERTAIN state. Apply audited transition to SENT only. Exact replay requires the same authorized actor, attempt and evidence; conflicting evidence fails. No SMTP, invoice creation, payment state or subscription date change. Server sets audit time. No inference from absence of provider logs, no automatic requeue. Provider acceptance is not proof of inbox delivery.

Map denied/missing cross-tenant resources consistently without revealing existence (e.g. generic 404 for resources outside scope), malformed request 400, non-admin 403, unauthenticated 401, valid scoped conflict 409, dependency failure 503. Retain internal typed error category only. Do not reuse an HTTP replay cache that bypasses fresh authorization. DB uniqueness and exact replay are the authoritative idempotency controls.

## Trust boundaries and rollout requirements

- Separate trusted provider ingestion from operator confirmation. Correlation must be stable per outbound attempt, persisted before send, not derived from invoice alone. #904 fixture reuses a lease token as correlation; production must separate public/provider correlation from the private fencing token. Prove provider metadata propagation, authenticity, recipient/attempt binding, positive acceptance and deduplication; never trust caller-supplied evidence. Keep raw provider payloads, recipient addresses, secrets and tokens out of logs. No historical token fabrication.
- Shared API pool cannot use session_user as the individual actor; a restricted trusted backend must pass validated actor explicitly via a parameterized narrowly granted entrypoint. Deny direct helper/table access to browser roles, application callers and ingestion role, except the narrowly required capabilities. The trusted service credential is a trust boundary, not proof of user identity. No client-accessible SECURITY DEFINER in public; if required, isolate non-exposed schema, pinned search_path, non-login restricted owner, explicit grants/revocations and review RLS / Data API exposure. No reliance on role name alone. Do not let current privileged Prisma connection nullify the claimed boundary.
- Grant changes require separate authorized administration with audit, no self-grant or self-approval via reconciliation; revoke scope before allowing further confirmation. Existing scope table is only a fixture; business owner must approve actual grant policy and operator lifecycle.
- Persist original economic terms and versioned minimal recipient/render data with the invoice transaction; invoice amounts are authoritative. Historical NULL identities remain unreconciled unless independent evidence exists. #726 private invoice storage and historical exposure remain separate, no public upload.
- Verify actual catalog, auth mapping, RLS, grants, service role bypass, migration history and deletion paths by approved read-only checks. Use EXPAND -> MIGRATE -> CONTRACT, fence older billing writers before cutover, retain durable identity on rollback. No production migration or deployment while #244/#890 hold remains.

## Acceptance tests before enabling any route

1. Actual NestJS guard/controller harness: no bearer, expired token, pairing/service/legacy, forged body identity, revoked/stale ADMIN, network failure, mismatched principal, public override and development bypass; assert zero writes on denial.
2. DTO allowlist and scoped authorization, valid and invalid evidence, cross-advertiser no leakage, wrong attempt, current grant revoked between checks and transaction, replay after revoke, concurrent confirmations, injected rollback. Use real isolated PostgreSQL with restricted credentials; test raw helper/DML bypass, provider ingestion role, role escalation and no pool state leak across users.
3. Real provider contract in approved sandbox: authenticated positive acceptance, forged/duplicate/wrong recipient/attempt evidence and delayed delivery, uncertain result remains quarantined. No mail to actual customers.
4. Verify no changed invoice count, tax, amount, payment state or nextBillingDate, no re-send, no public storage, offline and financial regression gates. Metrics: low-cardinality decision/denial counts, uncertainty age, bounded queue backlog; no PII or secrets. At 10x use indexed scope/evidence lookups, bounded queues and short transactions, not per-user connections or unbounded scans.

Next bounded implementation: build a disabled NestJS authorization adapter and isolated tests against the current authentication interfaces; only then consider a scoped database adapter. Provider correlation and private storage remain separate gates. No route, database grants, schema change or production access is authorized by this document.
