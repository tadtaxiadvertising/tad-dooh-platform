# Payment intent ownership — EXPAND (issue #627)

Status: deferred from runtime schema following the production startup incident. The immutable EXPAND migration remains pending; admin-only containment remains active.

## Evidence and decision

At main 27f1adb, PaymentIntent has no authoritative payer identity. Lead.type identifies a category, referrerId identifies the referrer, and lead contact fields are supplied as contact information. None proves ownership. Auth request IDs are not uniform across authentication paths; use verified role/entity identity and authoritative account records for later access checks.

A separate registry preserves existing payment scalar projections and avoids changes to historical rows. One intent has at most one owner. Exactly one real Driver or Advertiser FK is required; deletion and mutation of referenced keys are restricted. Actor identity is recorded. No automatic ownership assignment, application read/write path, or self-service enablement is included.

## Release gates

- Review migration ordering, actual physical FK column types, Supabase grants and the exact production target. Verify independent backup and restore, then run the existing recovery/migration protocol. Do not merge for automatic deployment before those gates are satisfied.
- CI tests apply the actual migration to a disposable PostgreSQL fixture; confirm real Prisma relations, unique owner, check constraints, FK restrictions and client role denial.
- Verify an admin assignment workflow against trusted evidence of payer identity, with an immutable assignment audit, same-role account isolation, role/type consistency and transaction-safe writes. The database XOR alone does not establish type consistency or authorization.
- Determine how legacy records will be reconciled. Leave all ambiguous records unbound and restricted.
- Only after successful migration and review, enable scoped status/evidence access for verified accounts. Creation remains administrative until authoritative pricing and lead ownership are separately established. Do not infer ownership from payer-supplied metadata or references.
- Do not drop financial history, reassign existing owners automatically or change refund/commission rules.

## 10x

Primary key by intent and owner indexes support bounded lookup. No new service, queue or distributed lock. Assignment is expected to be infrequent; index overhead is limited to registry entries. Monitor authorization denials and ambiguous assignments without logging sensitive payer data.


## Incident recovery compatibility

The 53-model API image failed closed against the confirmed 52-model catalog. Restore the exact pre-EXPAND schema from 27f1adb while retaining all later payment-service code, strict parity checks and production migration/release holds. No runtime consumer of the ownership delegate was found. Never drop a table or remove/edit an applied migration to achieve compatibility. The original migration stays unchanged in history; do not run the ordinary migration runner against production. The fixture runs all payment regressions before creating the ownership table and then verifies the actual pending SQL through independent PostgreSQL clients.

Production deployment is an operator-controlled recovery action, not authorized by this repository change alone. Freeze EasyPanel automatic builds, use the verified compatible candidate only after exact-SHA checks and operator review, then confirm strict parity and HTTPS readiness. The existing release hold stays BLOCKED. Reintroduce the Prisma model only after the owner-confirmed target has an independently verified restore, reviewed additive migration and confirmed physical contract. No ownership assignment or self-service activation is enabled.

## Prevent premature schema activation

The required Prisma Validation job pins the runtime schema to the exact Git blob reviewed in recovery #641. Any byte change (including additions to existing models) fails CI before Prisma validation and generation. This is deliberately conservative during recovery: even a formatting-only schema change requires review. To advance the pin, first obtain current backup/restore and verified target compatibility through the separate recovery review, then update the pin explicitly in the reviewed schema activation PR. Never change the pin merely to make CI green. This is a repository control for accidental drift, not proof of live schema parity, a signature, or a replacement for branch protection. EasyPanel auto-build settings remain operator-controlled; the runtime parity guard and production migration/release holds stay intact.

The API Dockerfile runs the same pin check before installing dependencies, including when an external orchestrator builds directly from Git without executing CI. This covers the repository's standard Dockerfile, not already-built images, alternative Dockerfiles or an intentionally changed pin. Deployment source, immutable image identity, credential separation and readiness remain operator responsibilities. The guard has no production credentials or network calls.
