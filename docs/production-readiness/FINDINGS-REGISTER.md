# TAD production readiness — evidence register

Baseline: 2026-12-22 (America/Santo_Domingo).
Code baseline: `aeea93a257aaf246a869e85a1035782ed6ec9f92`.
Status: **NO-GO for unrestricted commercial launch**. This is a working register, not a release certificate.

## Evidence and handling

The database was inspected read-only in the authorized project. Detailed production counts, account information and operational logs remain in the authorized audit conversation; do not copy private records, connection strings, credentials, or raw logs into this public repository. Catalog observations are distinct from proof of runtime behavior. Reuse the baseline and refresh only changed evidence.

## Priority register

| ID | Priority | Observation | Evidence / state | Closure criterion |
|---|---|---|---|---|
| F15 | P0 | Payroll settlement recomputed the amount and allowed concurrent credits | [RED #997](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/997); [candidate #1018](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1018); [six GREEN contracts](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51211462650) | Current-head CI, atomicity, replay, review, safe integration; not merged at audit observation |
| F15-R | P0 | Rollback after wallet write | [commit cb8aa04](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/cb8aa04759527f464c4b5d048eebddd0d5e38448), [CI step success](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51212618621), detailed logs pending | Exact failure injection, rollback, retry once, complete CI |
| SEC-005 | P1 | es-toolkit vulnerable version in root dependency graph | [advisory](https://github.com/advisories/GHSA-mc5p-3gj7-h877), root audit failure; isolated rehearsal in progress | Correct root lock graph, high audit pass, full CI |
| SEC-006 | P1 | Axios vulnerable version in root dependency graph | [advisory](https://github.com/advisories/GHSA-6746-99mh-37fc), root audit failure; [rehearsal](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51213328593) | Correct root lock graph, high audit pass, full CI |
| FIN-001 | P1 | Float monetary fields | Prisma schema and live catalog agree | Exact monetary representation, expand/migrate/contract, reconciliation and tests |
| FIN-003 | P1 | Bulk payroll creation aborts if any record already exists | FinanceService.triggerMonthlyBilling source review; partial failure scenario not reproduced yet | Isolated fault and retry tests; preserve existing authorized amounts; resumable generation |
| AUTH-001/002 | P1 | Driver identity linkage and signup/login mismatch | auth.service.ts and catalog; historical docs/security/driver-auth-schema-gap-20261029.md | Ownership-verified linking and signup/session E2E; no email-prefix inference |
| OPS-001 | P1 provisional | Pooler errors | Logs observed, root cause not confirmed; PR #999 separate first-connect evidence | Classify failures, prove root cause, verify runtime readiness and recovery |
| DB-001/002/003 | P1 provisional | Missing FK constraints relative to logical relations; legacy compatibility columns | Catalog and Prisma; docs/incidents/recovery-217/identity-relations/README.md | Review recovery history, real dependencies, migration rehearsal and reconciliation |
| SEC-004 | P1 provisional | Effective authorization contract | Table grants and RLS catalog inspected; exposure not demonstrated | API ownership/RBAC and effective DB role tests; do not enable RLS blindly |
| OFF-001 | P1 provisional | Replay identity for nullable video IDs | Playback unique key catalog; application behavior unverified | Stable event identity, crash/restart/reconnect and deduplication tests |
| FIN-002 | P2 | Reconciliation flags for missing subscriptions | Aggregate category inspected; no monetary discrepancy established | Explain expected subscription state, reconcile against authoritative records |
| FIN-004 | P2 | Notification delivery after commit | FinanceService post-commit notification; durability unverified | Existing notification queue review, durable retry without duplicate effects |
| DATA-001 | P2 | Storage objects with no rows in examined media tables | Catalog and aggregate counts; actual file use unverified | Reconcile references and ownership; no deletion without evidence |
| SEC-001 | P2 | Compromised password protection disabled | Supabase advisor | Assess availability and enable after auth regression |
| SEC-002/003 | P2 | Mutable function search paths | Supabase advisor | Review function privileges and schema-qualified references; verified migration |

## Release gates

Zero open P0/P1 release blockers; no destructive database migration; no secret exposure; exact financial reconciliation; tested backup restore; tested offline queue and player on devices; user journey E2E across driver (web/native), advertiser, admin, API and device; CI/security checks; production readiness/rollback evidence and explicit release approval. Passing isolated fixture contracts is not equivalent to deployment or real-user certification.

## Next steps

1. Review security rehearsal output; apply only generated, reviewed dependency changes in a separate PR; full CI.
2. Verify F15 rollback log and all checks on the actual head; reconcile legacy paid data contract; review before integration.
3. Reproduce FIN-003 partial generation and AUTH-002 identity flow on isolated fixtures. Do not modify production identities or financial rows.
4. Continue the existing recovery-217 evidence, backup restoration, permissions, offline durability, telemetry, portals and pilot gates.

No production changes are authorized by this document. Keep state transitions evidence-based; do not mark findings closed merely because a candidate exists.

## Update — verified dependency candidate and FIN-003 reproduction

- F15: all seven isolated payroll contracts passed at commit `cb8aa04759527f464c4b5d048eebddd0d5e38448`, including rollback and retry after wallet write. [CI 51212618621](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51212618621). The PR #1018 is still open; do not treat this as deployment certification.
- SEC-005/006: exact pnpm-generated patch from rehearsal 51213762447 transferred with matching Git blob hashes to [PR #1019](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1019), commit `e44466803036e2a39670f48388461c94695e0798`. Official Security Audit, TypeScript, lint, Prisma and frozen installation gates passed in [CI 51214350731](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51214350731). Full CI and integration pending; moderate/low dependency findings remain to triage.
- FIN-003: source review confirmed the period-wide early return, individual writes, and per-driver calculation error sentinel filtered as zero. New isolated PostgreSQL harness covers partial-period replay, write failure and retry, concurrent requests, and explicit calculation failure. [Reproduction 51214689536](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51214689536) was in progress at observation. No production mutation or service fix yet.

Release decision remains NO-GO. Do not merge a failing or unreviewed candidate or deploy as part of this audit.

### FIN-003 RED confirmed; candidate prepared

[Original run 51214689536](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51214689536) reproduced four failed contracts with synthetic calculation results and real PostgreSQL writes: existing-period resume, database failure/retry (one row committed before failure), concurrent generation, and calculation error reporting. Candidate commit [e6d00cf](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/e6d00cfb3901c74be22c914ea82488e40ed10518) uses createMany with skipDuplicates, existing unique key and pre-write calculation validation. [Candidate run 51215009722](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51215009722) was in progress. Not yet verified or integrated. The old API troubleshooting guidance to delete payroll rows is unsafe: never follow it; replace with a documented resumable generation and reconciliation procedure before release. Pending: validate caller compatibility, authorization, persisted-vs-displayed amount consistency, full CI, and 10x volume. No production writes.

## Update — SEC/F15 merged, FIN-003 integration and driver authentication

- As observed on 2026-12-23, [PR #1019](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1019) and [PR #1018](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1018) are merged, all recorded PR workflows successful. This certifies integration, not production deployment. Main observation: `4cbe7e358513ffbc3bd871f2b121a7eb008fe771`.
- FIN-003: [isolated GREEN run 51215009722](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51215009722) confirms four contracts passed; fault-injected insert left zero partially committed rows and retry completed the period. Existing [PR #1021](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1021) initially failed compilation because merging F15 duplicated Injectable/Logger imports (TS2300). [Commit 3bb4c09](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/3bb4c09fcd0f0f1cf9311d0f24dc9022cdbb3471) reconciles imports, preserves F15, adds permanent FIN-003 CI gate and replaces destructive payroll troubleshooting advice. [New CI 51266618238](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51266618238) and Docker 51266618282 pending at observation. Full real calculation and 10x tests remain pending.
- AUTH-002: current portal signup calls /auth/driver/register, storing a Prisma Driver with bcrypt but no Supabase identity. Actual web login calls /drivers/login (not /auth/login), which issues a local legacy JWT after bcrypt verification. SupabaseAuthGuard restricts legacy DRIVER tokens to explicitly opted-in GET reads; source search identified drivers/me/hub. JwtStrategy independently requires Supabase getUser. This explains a static incompatibility for protected onboarding writes; no production end-to-end failure reproduced yet. Do not broaden legacy access. Reuse docs/security/driver-auth-identity-contract-20261029.md and recovery-217 linkage evidence. Verify canonical phone/ownership, identity provisioning and retries, authorization, browser/mobile flows and rollback in staging. No Auth records mutated.

NO-GO remains until release gates and production verification are satisfied.

## Update — FIN-003 full CI and AUTH-002 session characterization

- [PR #1021](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1021), head `3bb4c09fcd0f0f1cf9311d0f24dc9022cdbb3471`: [full CI](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51266618238) and [Docker](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51266618282) passed, including both payroll contracts and offline regressions. Open, no independent review recorded at observation; no merge or production deployment executed in this session. Confirm safe release/approval path before integration.
- AUTH-001/002: refreshed only aggregate identity compatibility evidence; phone canonicalization and ownership must be resolved before linking. No individual identity values or raw production output are stored here. No provider configuration or identity mutation performed.
- [Characterization candidate 24a06f5](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/24a06f50e2002340a423598ebedb9fa6636cd107) combines real AuthService.registerDriver, DriversService.login, bcrypt/JWT and SupabaseAuthGuard with synthetic in-memory persistence. It checks that the legacy hub read is allowed but protected onboarding operations denied. This is a characterization test, not a target acceptance test or real provider E2E. Pending run, provider/SMS configuration verification, canonical phone policy, explicit ownership proof, durable provisioning recovery, verified-session integration and own-resource authorization tests. Preserve current legacy access boundaries.

No production writes; NO-GO remains.

## Update — FIN-003 merged and verified-phone session candidate

- [PR #1021](https://github.com/tadtaxiadvertising/tad-dooh-platform/pull/1021) is merged as observed at main `3f6a0fc6818a668c60fcd051cb8e41e78ed28231`; full CI and Docker approved. FIN-003 and DATA-002 integrated in source; deployment and real calculation/10x certification remain pending.
- [AUTH-002 characterization 51269132749](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51269132749) passed the real service/guard synthetic fixture: registration and legacy login succeed; explicitly scoped hub read succeeds; protected agreement and bank writes are denied. This reproduces the existing boundary, not a fix. Do not weaken legacy restrictions.
- Candidate [fd5c1fa](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/fd5c1fab92a96f73cf0845b57aea1871ba27a018) introduces an unregistered phone-session verifier with a fresh isolated anon client, provider-confirmed phone, current app_metadata, exact durable authUserId link, and existing driver status rules. Proposed syntax limited to Dominican 809/829/849 numbers, not an ownership assertion or a legacy migration. No provisioning, claims writes, runtime route, production access or new authorization. [Run 51270063418](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51270063418) pending at observation. Verify candidate, confirm provider/SMS/confirmation policy in staging, design recoverable provisioning with explicit ownership proof and durable correlation, then test actual web/mobile onboarding and per-operation ownership/revocation. Existing financial authorization controls stay unchanged.

No production mutation; commercial release remains NO-GO.

Follow-up: workflow 51270063418 completed successfully, including the isolated candidate and existing login/guard regression suites. This is synthetic CI evidence only; no phone provider, provisioning, route or production authorization is certified.

## Update — AUTH-001 recoverable new-driver finalizer candidate

- Main observed at `3f6a0fc6818a668c60fcd051cb8e41e78ed28231`. Existing PRs #1024 (characterization), #1025 (verified phone session), and #1026 (register) remain open; no duplicate PR created.
- Candidate [0c50712](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/0c507121c44fdb8a9aa45eb9d84e66220a951914) on validation/auth001-driver-link-recovery-20261223 is stacked on the verified-phone candidate. New-driver-only finalizer requires a fresh provider-verified subject, confirmed phone and server-owned neutral onboarding marker. No account/claims creation, public route, credential storage, legacy linking or financial permissions. Reuses unique phone/authUserId keys, createMany skipDuplicates, and subject-based replay; conservative legacy phone collision check is not an atomic canonical-uniqueness guarantee against other writers. No existing rows modified. Unknown commit outcome returns retry-required, never deletes an Auth identity.
- [Run 51271851609](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51271851609) queued at observation. Seven contracts on disposable PostgreSQL with a synthetic provider: replay, same-subject concurrency, competing subjects, legacy collision, proof denial, insert failure/retry, lost commit acknowledgment/retry. Also API TypeScript and existing phone/guard regressions. Not real provider E2E.
- Release gates: confirm actual Auth phone/SMS policy and non-anonymous verified session behavior in staging; implement trusted durable reservation and provider account creation/recovery, neutral marker issuance and subsequent claims activation only after durable ownership; canonical uniqueness across all creation/edit paths (legacy collision inventory, indexed lookup or equivalent, safe expand/migrate/contract); preserve vehicle form data and browser/mobile flows; separate reviewed legacy-account migration; verify current session/ownership at sensitive writes. No automatic deployment, no production changes, NO-GO.

## Update — AUTH-001 eight recovery contracts verified

- Register baseline #1026 is merged; main observed at `3129cd073fa4895b380cf3bcb3a80ed441edcce0`. Existing #1024, #1025 and #1027 remain open at observation.
- Initial AUTH-001 run 51271851609 passed TypeScript but failed before PostgreSQL contracts due to duplicate lexical declaration in the harness. [Commit e467096](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/e46709614a413e7581d17c707a74f5f193adfd3c) repairs syntax and the same-subject race between initial lookup and phone compatibility probe, adds deterministic interleaving and syntax preflight.
- [Run 51373473562](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51373473562) completed successfully: TypeScript, eight PostgreSQL contracts and 64 login/guard/candidate tests passed. Synthetic Auth only, no real provider E2E; general PR CI/Docker still running. No integration or deployment claimed.
- Proposed [AUTH-001 provisioning recovery contract](AUTH-001-PROVISIONING-RECOVERY.md) defines reservation lifecycle, unknown outcomes, verified subject, durable link and claims activation. The existing idempotency store is not approved for durable provisioning until its retention and cleanup are verified; the current constant marker must be replaced by a unique server-controlled correlation before runtime exposure. Canonical uniqueness across all writers, full vehicle/profile input preservation, provider configuration and real staging verification remain blockers.

No production mutations or new permissions; commercial launch remains NO-GO.

## Update — AUTH-003 single-use provisioning reservation candidate

- Architecture PR #1028 merged; main observed at `554c2fe8f25db5ed5ac8b1a06954e8e7c1517c66`. AUTH-001 #1027 and AUTH-002 #1025 passed their isolated contracts but full CI initially failed only the format gate. Formatting-only commits 8970259 and 8fa3dca reduced the warnings; the remaining exact formatter output is being generated in the isolated read-only branch validation/auth-candidate-prettier-20261223. Do not disable the format gate.
- Retention source inspection: BiScheduler retains both uncertain locks and expired completed keys. A read-only catalog check verified RLS and absence of examined anon/authenticated table grants on idempotency_keys. Actual deployed scheduler, effective application role and archival policy remain unverified. No live records or identifiers are published here.
- [AUTH-003 candidate a7384f9](https://github.com/tadtaxiadvertising/tad-dooh-platform/commit/a7384f9f645a54313e64393793d1bf3745903431) uses a dedicated namespace, atomic unique reservation, HMAC binding of noncredential fields and exactly one synthetic provider invocation per attempt. Provider/DB unknown outcomes stay locked; no automatic repeat, role activation, account deletion or public receipt. The HMAC binding is not an authentication factor or a backup of the form. The neutral provider adapter is not implemented, and the current candidate is not a public route.
- [Run 51377126922](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/51377126922): TypeScript, fixture syntax and seven real PostgreSQL contracts passed with synthetic provider, including concurrent same-attempt requests, lost acknowledgement, failed receipt, correlation mismatch and no financial or driver writes. Not provider E2E. Release blockers: unique canonical phone across ALL writers and attempts, trusted provider adapter and real phone confirmation, bounded retries and rate limits, protected binding-key lifecycle, authoritative recovery of uncertain outcomes, finalization checking the original binding and complete form/vehicle data, role activation only after committed ownership, staging/rollback and deployment identity. No production mutation.
