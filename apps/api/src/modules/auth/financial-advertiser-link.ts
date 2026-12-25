import {
  advertiserReceiptNamespace,
  isBoundAdvertiserRequestHash,
  matchesReviewedAdvertiserRequestHash,
} from "./advertiser-receipt-protocol";
import type { PrismaClient } from "@prisma/client";

type CommittedLink = {
  authUserId: string;
  entityId: string;
  correlation: string;
};

export type AdvertiserLinkDecision =
  | ({ kind: "advertiser-committed-link" } & CommittedLink)
  | { kind: "denied" | "unavailable" };

type ReviewedLink = CommittedLink & {
  reviewedRequestHash?: string;
  originalCampaignId?: string;
};

export interface AdvertiserLinkAuthority {
  // Independently reviewed, uniquely bound subject/entity/correlation.
  // A receipt lookup alone cannot implement this port.
  readUniqueLink(expected: CommittedLink): Promise<ReviewedLink | null>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 && uuid.test(v);

type EvidenceDecision =
  | ({ kind: "advertiser-committed-link"; campaignId: string } & CommittedLink)
  | { kind: "denied" | "unavailable" };

async function resolveCommittedAdvertiserEvidence(
  prisma: Pick<PrismaClient, "idempotencyKey">,
  authority: AdvertiserLinkAuthority,
  authUserId: string,
  entityId: string,
  correlation: unknown,
  requireOriginalCampaign: boolean,
): Promise<EvidenceDecision> {
  if (
    !isUuid(authUserId) ||
    !isUuid(entityId) ||
    typeof correlation !== "string" ||
    correlation.length !== 64 ||
    !/^[a-f0-9]{64}$/.test(correlation)
  )
    return { kind: "denied" };

  try {
    const expected = { authUserId, entityId, correlation };
    const link = await authority.readUniqueLink(expected);
    if (
      !link ||
      link.authUserId !== authUserId ||
      link.entityId !== entityId ||
      link.correlation !== correlation ||
      ((requireOriginalCampaign ||
        isBoundAdvertiserRequestHash(link.reviewedRequestHash)) &&
        !isUuid(link.originalCampaignId)) ||
      (link.originalCampaignId !== undefined &&
        !isUuid(link.originalCampaignId))
    ) {
      return { kind: "denied" };
    }

    const row = await prisma.idempotencyKey.findUnique({
      where: { key: correlation },
      select: {
        driverId: true,
        path: true,
        method: true,
        requestHash: true,
        isLocked: true,
        response: true,
        responseHeaders: true,
      },
    });
    if (
      !row ||
      row.driverId !== advertiserReceiptNamespace ||
      row.path !== "/onboarding/advertiser" ||
      row.method !== "POST" ||
      !matchesReviewedAdvertiserRequestHash(
        row.requestHash,
        link.reviewedRequestHash,
      ) ||
      row.isLocked !== false ||
      row.responseHeaders !== null ||
      !row.response ||
      Buffer.byteLength(row.response, "utf8") > 4096
    )
      return { kind: "denied" };

    let receipt: unknown;
    try {
      receipt = JSON.parse(row.response);
    } catch {
      return { kind: "denied" };
    }
    if (
      !receipt ||
      typeof receipt !== "object" ||
      Array.isArray(receipt) ||
      !("state" in receipt) ||
      receipt.state !== "COMMITTED" ||
      !("authUserId" in receipt) ||
      receipt.authUserId !== authUserId ||
      !("advertiserId" in receipt) ||
      receipt.advertiserId !== entityId ||
      !("campaignId" in receipt) ||
      !isUuid(receipt.campaignId) ||
      (link.originalCampaignId !== undefined &&
        receipt.campaignId !== link.originalCampaignId)
    ) {
      return { kind: "denied" };
    }

    return {
      kind: "advertiser-committed-link",
      ...expected,
      campaignId: receipt.campaignId,
    };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Historical admission evidence only; never authorizes a resource or payment. */
export async function resolveHistoricalAdvertiserLink(
  prisma: Pick<PrismaClient, "idempotencyKey">,
  authority: AdvertiserLinkAuthority,
  authUserId: string,
  entityId: string,
  correlation: unknown,
): Promise<AdvertiserLinkDecision> {
  const evidence = await resolveCommittedAdvertiserEvidence(
    prisma,
    authority,
    authUserId,
    entityId,
    correlation,
    true,
  );
  if (evidence.kind !== "advertiser-committed-link") return evidence;
  return {
    kind: evidence.kind,
    authUserId,
    entityId,
    correlation: evidence.correlation,
  };
}

/** #627 candidate only; no provider, route, or financial permission. */
export async function resolveFinancialAdvertiserLink(
  prisma: Pick<PrismaClient, "idempotencyKey" | "campaign">,
  authority: AdvertiserLinkAuthority,
  authUserId: string,
  entityId: string,
  correlation: unknown,
): Promise<AdvertiserLinkDecision> {
  const evidence = await resolveCommittedAdvertiserEvidence(
    prisma,
    authority,
    authUserId,
    entityId,
    correlation,
    false,
  );
  if (evidence.kind !== "advertiser-committed-link") return evidence;
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: evidence.campaignId },
      select: {
        advertiserId: true,
        advertiserRef: { select: { id: true } },
      },
    });
    if (
      !campaign ||
      campaign.advertiserId !== entityId ||
      campaign.advertiserRef?.id !== entityId
    )
      return { kind: "denied" };
    return {
      kind: evidence.kind,
      authUserId,
      entityId,
      correlation: evidence.correlation,
    };
  } catch {
    return { kind: "unavailable" };
  }
}
