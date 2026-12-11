# CRO: conversion and attribution contract — 2026-12-11

Baseline: main `7181ee50f20ec98818513b08ca96dd5746ce26b7`. Scope: public landing measurement and read-only design; no operational modifications.

## Verified local transport

PR #786 passed Quality Gates, Docker Image CI and the separate [loopback HTTP contract](https://github.com/tadtaxiadvertising/tad-dooh-platform/actions/runs/48883415016/job/150330678758). Logs explicitly show PASS for both portals: one script load, exact view/CTA/simulator receipts, denied/revoked silent. Main quality 48886485015 and Docker 48886484761 also passed. This verifies the synthetic collector, not live Umami. No real conversion or production schema was tested.

## Source evidence and findings

| ID | Severity | Evidence | Impact / cause | Recommendation and verification |
| --- | --- | --- | --- | --- |
| CRO-ATTR-01 | P2 | DriverRegistrationWizard.tsx:144–154; auth.service.ts:728–759 | Successful registration creates a pending driver with unpaid subscription and unaccepted contract, not an operational driver. | Count committed registration separately from approval/activation. Test canonical state transitions before reporting activation. |
| CRO-ATTR-02 | P2 | advertiser onboarding.tsx:290–365; onboarding.service.ts:228–289 | Successful idempotent registration creates PENDING_REVIEW advertiser and PENDING_PAYMENT campaign. Not a sale. | Count persisted request/account and payment separately. Verify retries and lost response using existing isolated registration fixtures. |
| CRO-ATTR-03 | P2 | payment-evidence.service.ts:409–453, 465–576 | Canonical manual confirmation atomically claims UNDER_REVIEW -> PAID, creates PaymentVerification PAYMENT_CONFIRMED. Both referral handlers return early without referrer; lead CONVERTED is updated after referral commission claim, not for every paid lead. Advertiser handler comment suggests campaign activation but body shown does not update campaign. | Never use Lead.CONVERTED alone or payment confirmation as proof of active campaign/driver. Register operational gap separately; reconcile all payment pathways, then verify referred and non-referred fixtures and actual activation gates. No change to finance in this PR. |
| CRO-ATTR-04 | P2 | Prisma ConversionEvent model declares unique idempotencyKey, type, entityId, confirmedAt; repository search for conversionEvent.create/upsert found no writer. | Schema alone does not prove events exist or deployed DB parity. | Inventory all write paths and authorized read-only schema/count evidence before relying on table; do not create a duplicate ledger. |
| CRO-ATTR-05 | P2 | Landing events contain role, bounded fields, no shared acquisition ID. Existing referral code is business attribution, not web-session attribution. | Cannot link optional browser events to a particular committed account or paid transaction. Existing reports cannot establish individual conversion rates from raw totals. | Keep separate aggregate engagement and business outcomes. Validate live provider and ownership before considering consented correlation; no fingerprinting, identity or referral code in Umami. |

## Proposed measurement definitions (not implemented)

| Metric | Candidate source of truth | Unit and exclusion |
| --- | --- | --- |
| Consented landing views | Umami landing_view by role | Accepted SDK dispatch / received event, not unique person |
| Simulator engagement | simulator_engaged by role | Once per mounted simulator with effective consented change; not a unique account |
| Intent | cta_clicked by actual destination | Click, not signup or sale; disabled signup routes are informational |
| Driver registration | Committed Driver creation in public registration path | Distinct internal driver ID, count only confirmed creation, exclude admin/seed/test rows; source coverage needs validation |
| Advertiser registration | Committed onboarding transaction and receipt | Distinct advertiser ID; do not double count idempotent replay; not approval or payment |
| Paid business | Canonical committed payment plus verification/ledger reconciliation | Distinct validated payment intent, per type and paidAt; define refunds and reconcile other payment paths before totals |
| Driver activation | Canonical authorized readiness transition | Distinct driver ID at first verified operational readiness; current status alone is not historical transition evidence |
| Campaign activation | Authorized campaign lifecycle transition | Distinct campaign ID at first validated activation; payment alone insufficient |

No operational metric above is certified in production. Internal IDs remain internal; only authorized aggregate results should be reported. Do not infer a unique-user conversion rate by dividing unrelated event totals or comparing populations with different consent coverage.

## Safe next steps

1. Read-only review of live Umami configuration and aggregate event availability using an authorized account; never disclose credentials or event-level personal information. Confirm correct website/role segmentation and reporting interval.
2. Verify schema parity and canonical business state transitions with authorized read-only evidence, preferably staging/isolated fixtures. Reconcile manual and other payment routes; record unresolved scope and refund treatment.
3. Define cohort, time window, deduplication, source coverage and approved numerator/denominator. Separate intent, submitted, approved, paid and active.
4. If an actual attribution requirement remains, design the smallest consent-aware contract after explicit review. Do not add a tracking identifier, event writer, migration, public signup or changes to financial transactions here.
5. Evaluate 10x volume: reuse indexed operational sources and bounded aggregate queries; no per-visitor database writes, join of raw personal data with web analytics, queues or new service.

Status: source audit and local transport verified. Conversion attribution and live provider validation blocked on authorized evidence; no production writes or deployment.
