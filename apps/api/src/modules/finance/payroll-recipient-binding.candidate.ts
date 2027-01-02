import { UnauthorizedException } from "@nestjs/common";
import type { PrismaClient } from "@prisma/client";
import { BUSINESS_RULES } from "../../common/constants/business-rules";
import { assertCommittedDriverSession } from "../auth/committed-driver-session";
import { canonicalDriverPhone } from "../auth/driver-phone-session.candidate";
import type { SupabaseService } from "../supabase/supabase.service";

type RecipientDecision =
  | { kind: "bound"; phone: string }
  | { kind: "denied" | "unavailable" };
  { kind: "bound"; phone: string } | { kind: "denied" | "unavailable" };

/**
 * Internal candidate only. The driver ID must come from recorded payroll
 * evidence, never from a caller-selected destination. A successful lookup
 * does not authorize dispatch: revalidate at the future delivery boundary.
 * No email inference, fallback, account mutation, logging or transport.
 */
export async function resolveRecordedPayrollPhone(
  provider: Pick<SupabaseService, "getClient">,
  prisma: Pick<PrismaClient, "driver" | "idempotencyKey">,
  driverId: string,
): Promise<RecipientDecision> {
  const select = {
    id: true,
    authUserId: true,
    phone: true,
    status: true,
    isSimulated: true,
  } as const;
  const { INITIAL, ACTIVE } = BUSINESS_RULES.STATUS.DRIVER;
  const now = Date.now();

  try {
    const driver = await prisma.driver.findUnique({
      where: { id: driverId },
      select,
    });
    const phone = canonicalDriverPhone(driver?.phone);
    if (
      !driver ||
      driver.id !== driverId ||
      !driver.authUserId ||
      driver.isSimulated !== false ||
      (driver.status !== INITIAL && driver.status !== ACTIVE) ||
      !phone
    ) {
      return { kind: "denied" };
    }

    const client = provider.getClient();
    if (!client) return { kind: "unavailable" };
    const admin = client.auth.admin;
    const { data, error } = await admin.getUserById(driver.authUserId);
    if (error) return { kind: "unavailable" };
    const user = data?.user;
    if (!user) return { kind: "denied" };
    const meta = user.app_metadata;
    const confirmedAt = Date.parse(user.phone_confirmed_at || "");
    const pendingPhone = "new_phone" in user ? user.new_phone : undefined;
    const ban = "banned_until" in user ? user.banned_until : undefined;
    const banDate = typeof ban === "string" ? Date.parse(ban) : NaN;
    const hasInvalidBan =
      ban != null && (!Number.isFinite(banDate) || banDate > now);
    const hasPendingPhone = pendingPhone != null && pendingPhone !== "";
    if (
      user.id !== driver.authUserId ||
      user.is_anonymous !== false ||
      canonicalDriverPhone(user.phone) !== phone ||
      !Number.isFinite(confirmedAt) ||
      confirmedAt > now ||
      hasPendingPhone ||
      hasInvalidBan ||
      meta?.role !== "DRIVER" ||
      meta.entityId !== driverId ||
      meta.tad_onboarding_reservation !== undefined ||
      meta.tad_driver_registration !== undefined
    ) {
      return { kind: "denied" };
    }

    await assertCommittedDriverSession(
      prisma,
      meta.tad_driver_activation,
      driver.authUserId,
      "DRIVER",
      driverId,
    );

    // The provider call and the receipt check are not a distributed lock.
    // Reject local identity changes observed before returning this candidate.
    const current = await prisma.driver.findUnique({
      where: { id: driverId },
      select,
    });
    if (
      !current ||
      current.id !== driverId ||
      current.authUserId !== driver.authUserId ||
      current.isSimulated !== false ||
      (current.status !== INITIAL && current.status !== ACTIVE) ||
      canonicalDriverPhone(current.phone) !== phone
    ) {
      return { kind: "denied" };
    }
    return { kind: "bound", phone };
  } catch (error: unknown) {
    if (error instanceof UnauthorizedException) return { kind: "denied" };
    return { kind: "unavailable" };
  }
}
