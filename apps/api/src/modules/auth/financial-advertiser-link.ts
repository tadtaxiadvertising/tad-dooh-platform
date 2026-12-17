import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

type CommittedLink = {
  authUserId: string;
  entityId: string;
  correlation: string;
};

export type AdvertiserLinkDecision =
  | ({ kind: "advertiser-committed-link" } & CommittedLink)
  | { kind: "denied" | "unavailable" };

export interface AdvertiserLinkAuthority {
  // Independently reviewed, uniquely bound subject/entity/correlation.
  // A receipt lookup alone cannot implement this port.
  readUniqueLink(expected: CommittedLink): Promise<CommittedLink | null>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 && uuid.test(v);
const namespace = "public-advertiser-onboarding:single-use:v1";
const sentinel = createHash("sha256").update(namespace).digest("hex");

/** #627 candidate only; no provider, route, or financial permission. */
export async function resolveFinancialAdvertiserLink(
  prisma: Pick<PrismaClient, "idempotencyKey" | "campaign">,
  authority: AdvertiserLinkAuthority,
  authUserId: string,
  entityId: string,
  correlation: unknown,
): Promise<AdvertiserLinkDecision> {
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
      link.correlation !== correlation
    )
      return { kind: "denied" };

    const row = await prisma.idempotencyKey.findUnique({
      where: { key: correlation },
      select: {
        driverId: true,
        path: true,
        method: true,
        requestHash: true,
        isLocked: true,
        response: true,
      },
    });
    if (
      !row ||
      row.driverId !== namespace ||
      row.path !== "/onboarding/advertiser" ||
      row.method !== "POST" ||
      row.requestHash !== sentinel ||
      row.isLocked !== false ||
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
      !isUuid(receipt.campaignId)
    )
      return { kind: "denied" };

    const campaign = await prisma.campaign.findUnique({
      where: { id: receipt.campaignId },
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
    return { kind: "advertiser-committed-link", ...expected };
  } catch {
    return { kind: "unavailable" };
  }
}
