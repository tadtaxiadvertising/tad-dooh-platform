import type { Prisma } from "@prisma/client";
import type { AdvertiserLinkAuthority } from "./financial-advertiser-link";
import { isBoundAdvertiserRequestHash } from "./advertiser-receipt-protocol";

/**
 * Candidate authority independent of the mutable idempotency receipt.
 * Use the same transaction/read snapshot as the receipt and resource checks.
 * This is not permission to execute a payment or a replacement for checking
 * revocation/ownership at the actual write boundary.
 */
export function createRegistryAdvertiserLinkAuthority(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
): AdvertiserLinkAuthority {
  return {
    async readUniqueLink(expected) {
      const rows = await tx.$queryRaw<
        Array<{
          reviewed_request_hash: string | null;
          original_campaign_id: string | null;
        }>
      >`
        SELECT reviewed_request_hash, original_campaign_id
        FROM public.auth_subject_registry
        WHERE auth_subject = CAST(${expected.authUserId} AS uuid)
          AND origin = 'ADVERTISER' AND state = 'BOUND'
          AND entity_id = ${expected.entityId}
          AND registration_correlation = ${expected.correlation}
      `;
      if (rows.length !== 1) return null;
      const {
        reviewed_request_hash: hash,
        original_campaign_id: originalCampaignId,
      } = rows[0];
      if (!originalCampaignId) return null;
      if (hash === null) return { ...expected, originalCampaignId };
      if (!isBoundAdvertiserRequestHash(hash)) return null;
      return { ...expected, reviewedRequestHash: hash, originalCampaignId };
    },
  };
}
