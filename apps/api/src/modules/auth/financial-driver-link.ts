import type { PrismaClient } from "@prisma/client";

export type DriverLinkDecision =
  | { kind: "driver-auth-link"; authUserId: string; entityId: string }
  | { kind: "denied" | "unavailable" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * #627 candidate only. Resolve an existing Driver link from a fresh Auth
 * subject and the expected entity, not a caller-supplied phone or email.
 * This read grants no session, account, ownership or payment permission.
 * A future writer must revalidate the link within its authorization boundary.
 */
export async function resolveFinancialDriverLink(
  prisma: Pick<PrismaClient, "driver">,
  authUserId: string,
  entityId: string,
): Promise<DriverLinkDecision> {
  if (
    authUserId.length !== 36 ||
    entityId.length !== 36 ||
    !uuid.test(authUserId) ||
    !uuid.test(entityId)
  )
    return { kind: "denied" };

  try {
    const driver = await prisma.driver.findUnique({
      where: { authUserId },
      select: { id: true, authUserId: true },
    });
    if (!driver || driver.authUserId !== authUserId || driver.id !== entityId)
      return { kind: "denied" };
    return { kind: "driver-auth-link", authUserId, entityId };
  } catch {
    return { kind: "unavailable" };
  }
}
