import { UnauthorizedException } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import { BUSINESS_RULES } from "../../common/constants/business-rules";

/**
 * A provider session with DRIVER metadata is not proof of current ownership.
 * New activated registrations additionally require the exact durable receipt.
 * This check does not apply to the separately scoped legacy hub JWT.
 * SESSION_READY is reserved for a future reviewed activation protocol.
 */
export async function assertCommittedDriverSession(
  prisma: Pick<PrismaClient, "driver" | "idempotencyKey">,
  correlation: unknown,
  authUserId: string,
  role: string,
  entityId: string | null,
): Promise<void> {
  if (role !== "DRIVER" && correlation === undefined) return;

  const denied = () =>
    new UnauthorizedException("Sesión de conductor no autorizada.");
  if (
    role !== "DRIVER" ||
    !authUserId ||
    !entityId ||
    (correlation !== undefined &&
      (typeof correlation !== "string" || !/^[a-f0-9]{64}$/.test(correlation)))
  ) {
    throw denied();
  }

  const driver = await prisma.driver.findUnique({
    where: { authUserId },
    select: { id: true, authUserId: true, status: true },
  });
  const { INITIAL, ACTIVE } = BUSINESS_RULES.STATUS.DRIVER;
  if (
    !driver ||
    driver.id !== entityId ||
    driver.authUserId !== authUserId ||
    (driver.status !== INITIAL && driver.status !== ACTIVE)
  ) {
    throw denied();
  }
  if (typeof correlation !== "string") return;

  const receipt = await prisma.idempotencyKey.findUnique({
    where: { key: correlation },
    select: {
      driverId: true,
      path: true,
      method: true,
      isLocked: true,
      response: true,
    },
  });
  if (
    !receipt ||
    receipt.driverId !== "public-driver-onboarding:single-use:v1" ||
    receipt.path !== "/onboarding/driver" ||
    receipt.method !== "POST" ||
    receipt.isLocked ||
    receipt.response !==
      JSON.stringify({ state: "SESSION_READY", authUserId, driverId: entityId })
  ) {
    throw denied();
  }
}
