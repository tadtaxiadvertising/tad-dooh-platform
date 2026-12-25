import type { PrismaClient } from "@prisma/client";
import * as jwt from "jsonwebtoken";
import type { SupabaseService } from "../supabase/supabase.service";
import {
  advertiserReservationNamespace,
  advertiserReservationPath,
  buildAdvertiserRecoveryBinding,
  type AdvertiserBindingKey,
  type AdvertiserRecoveryForm,
  type AdvertiserRecoveryOffer,
} from "./advertiser-recovery-binding.candidate";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision = {
  kind: "receipt-recovered" | "denied" | "reconciliation-required";
};

/**
 * Candidate only. Trusted server must supply the original pricing decision
 * and the correct key version. Recover evidence, not a login or permission.
 * No provider administration, commercial write, classification or unlock.
 * Current v1 sentinel reservations intentionally cannot pass this protocol.
 */
export async function recoverAdvertiserProvisioningReceipt(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "idempotencyKey">,
  key: AdvertiserBindingKey,
  form: AdvertiserRecoveryForm,
  offer: AdvertiserRecoveryOffer,
  accessToken: unknown,
): Promise<Decision> {
  const binding = buildAdvertiserRecoveryBinding(key, form, offer);
  if (
    !binding ||
    typeof accessToken !== "string" ||
    !accessToken ||
    accessToken.length > 8192
  ) {
    return { kind: "denied" };
  }
  try {
    // Decode for shape/correlation only. Provider verification is mandatory.
    const claims = jwt.decode(accessToken);
    if (
      !claims ||
      typeof claims === "string" ||
      typeof claims.sub !== "string" ||
      !uuid.test(claims.sub) ||
      typeof claims.session_id !== "string" ||
      !uuid.test(claims.session_id) ||
      claims.role !== "authenticated" ||
      claims.aud !== "authenticated" ||
      claims.email !== binding.email ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000 ||
      claims.type !== undefined ||
      claims.purpose !== undefined
    ) {
      return { kind: "denied" };
    }
    const compatibleMetadata = (meta: unknown) => {
      if (!meta || typeof meta !== "object") return false;
      const m = meta as Record<string, unknown>;
      return (
        m.role === "ADVERTISER" &&
        m.tad_onboarding_reservation === binding.correlation &&
        m.entityId == null &&
        m.tad_driver_registration === undefined &&
        m.tad_driver_activation === undefined
      );
    };
    if (!compatibleMetadata(claims.app_metadata)) {
      return { kind: "denied" };
    }
    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "reconciliation-required" };
    const verified = await client.auth.getUser(accessToken);
    const user = verified.data?.user;
    if (
      verified.error ||
      !user ||
      user.id !== claims.sub ||
      user.is_anonymous !== false ||
      user.email !== binding.email ||
      !user.email_confirmed_at ||
      !Number.isFinite(Date.parse(user.email_confirmed_at)) ||
      !!user.phone ||
      user.phone_confirmed_at != null ||
      !compatibleMetadata(user.app_metadata) ||
      claims.exp <= Date.now() / 1000
    ) {
      return { kind: "denied" };
    }

    const scope = {
      key: binding.correlation,
      driverId: advertiserReservationNamespace,
      path: advertiserReservationPath,
      method: "POST",
      requestHash: binding.requestHash,
      isLocked: true,
      responseHeaders: null,
    };
    const response = JSON.stringify({
      state: "AUTH_CREATED",
      authUserId: user.id,
    });
    const recorded = await prisma.idempotencyKey.updateMany({
      where: { ...scope, response: null },
      data: { response },
    });
    if (recorded.count === 1) return { kind: "receipt-recovered" };

    // Read-only exact replay. Never adopt another subject, a completed
    // receipt, a legacy sentinel, or a reservation with changed form/offer.
    const existing = await prisma.idempotencyKey.findFirst({
      where: { ...scope, response },
      select: { key: true },
    });
    return { kind: existing ? "receipt-recovered" : "denied" };
  } catch {
    return { kind: "reconciliation-required" };
  }
}
