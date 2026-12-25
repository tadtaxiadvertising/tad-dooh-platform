import {
  advertiserReceiptNamespace,
  advertiserLegacyRequestHash,
  matchesReviewedAdvertiserRequestHash,
} from "./advertiser-receipt-protocol";
import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { User } from "@supabase/supabase-js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Candidate only. Call INSIDE the transaction which just created the
 * advertiser and initial campaign, after verified new Auth provisioning.
 * The caller owns that proof (never a public DTO or email lookup).
 * Any failure MUST escape the transaction callback to roll back all rows.
 * Never invoke from current runtime until the registry is deployed.
 */
export async function commitClassifiedAdvertiserRegistration(
  tx: Prisma.TransactionClient,
  proof: User,
  input: {
    correlation: string;
    advertiserId: string;
    campaignId: string;
    // Trusted original binding, never taken from the receipt or public DTO.
    reviewedRequestHash?: string;
  },
): Promise<void> {
  const { correlation, advertiserId, campaignId } = input;
  const subject = proof.id;
  const email = proof.email;
  const meta = { ...proof.app_metadata };
  const conflict = () =>
    new ConflictException("Advertiser registration requires reconciliation");
  if (
    !uuid.test(subject) ||
    !uuid.test(advertiserId) ||
    !uuid.test(campaignId) ||
    !/^[a-f0-9]{64}$/.test(correlation) ||
    proof.is_anonymous !== false ||
    !email ||
    meta?.role !== "ADVERTISER" ||
    meta.tad_onboarding_reservation !== correlation ||
    meta.tad_driver_registration !== undefined ||
    meta.tad_driver_activation !== undefined ||
    (meta.entityId != null && meta.entityId !== advertiserId)
  ) {
    throw conflict();
  }
  const requestHash = input.reviewedRequestHash ?? advertiserLegacyRequestHash;
  if (
    !matchesReviewedAdvertiserRequestHash(
      requestHash,
      input.reviewedRequestHash,
    )
  ) {
    throw conflict();
  }
  const reviewedHash =
    requestHash === advertiserLegacyRequestHash ? null : requestHash;
  const scope = {
    key: correlation,
    driverId: advertiserReceiptNamespace,
    path: "/onboarding/advertiser",
    method: "POST",
    requestHash,
  };
  const createdReceipt = JSON.stringify({
    state: "AUTH_CREATED",
    authUserId: subject,
  });
  const response = JSON.stringify({
    state: "COMMITTED",
    authUserId: subject,
    advertiserId,
    campaignId,
  });

  await tx.$queryRaw`
    SELECT "key" FROM public.idempotency_keys
    WHERE "key" = ${correlation} FOR UPDATE
  `;
  const receipt = await tx.idempotencyKey.findFirst({
    where: scope,
    select: { isLocked: true, response: true, responseHeaders: true },
  });
  if (!receipt || receipt.responseHeaders !== null) throw conflict();

  // Stable lock order: receipt -> advertiser -> campaign -> classification.
  // New rows are already owned by this transaction. Replay checks their link.
  await tx.$queryRaw`
    SELECT id FROM public.advertisers
    WHERE id = CAST(${advertiserId} AS uuid) FOR UPDATE
  `;
  await tx.$queryRaw`
    SELECT id FROM public.campaigns
    WHERE id = CAST(${campaignId} AS uuid) FOR UPDATE
  `;
  const advertiser = await tx.advertiser.findUnique({
    where: { id: advertiserId },
    select: { email: true, status: true },
  });
  const campaign = await tx.campaign.findUnique({
    where: { id: campaignId },
    select: { advertiserId: true, status: true, active: true },
  });
  if (
    !advertiser ||
    advertiser.email !== email ||
    !campaign ||
    campaign.advertiserId !== advertiserId
  ) {
    throw conflict();
  }
  const exactBinding = async () => {
    const rows = await tx.$queryRaw<Array<{ matches: boolean }>>`
      SELECT (origin = 'ADVERTISER' AND state = 'BOUND'
        AND registration_correlation = ${correlation}
        AND entity_id = ${advertiserId}
        AND original_campaign_id = CAST(${campaignId} AS uuid)
        AND reviewed_request_hash IS NOT DISTINCT FROM CAST(${reviewedHash} AS text)) AS matches
      FROM public.auth_subject_registry
      WHERE auth_subject = CAST(${subject} AS uuid) FOR UPDATE
    `;
    return rows[0]?.matches === true;
  };
  if (!receipt.isLocked) {
    if (receipt.response !== response || !(await exactBinding())) {
      throw conflict();
    }
    return; // Internal exact replay only. Never return anonymous credentials.
  }
  if (
    receipt.response !== createdReceipt ||
    meta.entityId != null ||
    advertiser.status !== "PENDING_REVIEW" ||
    campaign.status !== "PENDING_PAYMENT" ||
    campaign.active
  ) {
    throw conflict();
  }

  // Do not adopt any existing classification, even an apparently matching
  // one. The first binding and the committed receipt must be written together.
  const inserted = await tx.$executeRaw`
    INSERT INTO public.auth_subject_registry
      (auth_subject, origin, registration_correlation, state, entity_id, reviewed_request_hash, original_campaign_id)
    VALUES (CAST(${subject} AS uuid), 'ADVERTISER',
      ${correlation}, 'BOUND', ${advertiserId}, ${reviewedHash}, CAST(${campaignId} AS uuid))
    ON CONFLICT DO NOTHING
  `;
  if (inserted !== 1) throw conflict();
  const committed = await tx.idempotencyKey.updateMany({
    where: {
      ...scope,
      isLocked: true,
      response: createdReceipt,
      responseHeaders: null,
    },
    data: { isLocked: false, response },
  });
  if (committed.count !== 1) throw conflict();
}
