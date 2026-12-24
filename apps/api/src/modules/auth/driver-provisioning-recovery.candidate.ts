import type { PrismaClient } from "@prisma/client";
import * as jwt from "jsonwebtoken";
import type { SupabaseService } from "../supabase/supabase.service";
import {
  buildDriverRegistrationBinding,
  type DriverRegistrationForm,
} from "./driver-provisioning-reservation.candidate";

const namespace = "public-driver-onboarding:single-use:v1";
const path = "/onboarding/driver";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision = {
  kind: "receipt-recovered" | "denied" | "reconciliation-required";
};

/**
 * Unregistered AUTH-005 candidate. Recover the evidence of an Auth creation
 * using a freshly provider-verified, phone-confirmed neutral identity and
 * the original form binding. No administrative Auth operation, Driver write,
 * role activation, receipt disclosure or unlock. Real provider proof and
 * the authorization boundary must be certified before runtime exposure.
 */
export async function recoverDriverProvisioningReceipt(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "idempotencyKey">,
  bindingKey: Buffer,
  form: DriverRegistrationForm,
  accessToken: unknown,
): Promise<Decision> {
  const binding = buildDriverRegistrationBinding(bindingKey, form);
  if (
    !binding ||
    typeof accessToken !== "string" ||
    accessToken.length > 8192
  ) {
    return { kind: "denied" };
  }
  try {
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
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000 ||
      claims.type !== undefined ||
      claims.purpose !== undefined
    ) {
      return { kind: "denied" };
    }

    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "reconciliation-required" };
    const verified = await client.auth.getUser(accessToken);
    const user = verified.data?.user;
    const meta = user?.app_metadata;
    if (
      verified.error ||
      !user ||
      user.id !== claims.sub ||
      user.is_anonymous !== false ||
      (user.phone !== form.phone && user.phone !== form.phone.slice(1)) ||
      !user.phone_confirmed_at ||
      !Number.isFinite(Date.parse(user.phone_confirmed_at)) ||
      meta?.role !== "GUEST" ||
      meta.tad_driver_registration !== binding.correlation ||
      meta.entityId != null ||
      meta.tad_onboarding_reservation !== undefined
    ) {
      return { kind: "denied" };
    }

    const where = {
      key: binding.correlation,
      driverId: namespace,
      path,
      method: "POST",
      requestHash: binding.requestHash,
      isLocked: true,
    };
    const response = JSON.stringify({
      state: "AUTH_CREATED",
      authUserId: user.id,
    });
    const recorded = await prisma.idempotencyKey.updateMany({
      where: { ...where, response: null },
      data: { response },
    });
    if (recorded.count === 1) return { kind: "receipt-recovered" };

    // Replay and concurrent recovery are accepted only on the same exact
    // scope, request binding, verified subject and existing receipt.
    const existing = await prisma.idempotencyKey.findFirst({
      where: { ...where, response },
      select: { key: true },
    });
    return { kind: existing ? "receipt-recovered" : "denied" };
  } catch {
    // An uncertain database outcome is not grounds for another Auth create.
    return { kind: "reconciliation-required" };
  }
}
