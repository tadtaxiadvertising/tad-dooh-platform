import type { PrismaClient } from "@prisma/client";
import * as jwt from "jsonwebtoken";
import { lockDriverClassification } from "./driver-subject-classification.candidate";
import type { SupabaseService } from "../supabase/supabase.service";
import { BUSINESS_RULES } from "../../common/constants/business-rules";
import {
  buildDriverRegistrationBinding,
  type DriverRegistrationForm,
} from "./driver-provisioning-reservation.candidate";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision =
  | { kind: "claims-pending"; driverId: string }
  | { kind: "denied" | "retry-required" };

/**
 * AUTH-008 preparation only. Record the exact committed link awaiting claims
 * activation. This is NOT authorization to promote a user or issue a token.
 * No admin SDK calls, role changes, unlocked receipts or public route.
 * A future activator must revalidate current ownership, provider state and
 * all competing writers; this receipt alone is not sufficient authority.
 */
export async function prepareDriverClaimsActivation(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "$transaction">,
  bindingKey: Buffer,
  form: DriverRegistrationForm,
  token: unknown,
): Promise<Decision> {
  const input = form && {
    attemptId: form.attemptId,
    phone: form.phone,
    fullName: form.fullName,
    vehicleModel: form.vehicleModel,
    licensePlate: form.licensePlate,
  };
  const binding = buildDriverRegistrationBinding(bindingKey, input);
  if (!binding || typeof token !== "string" || token.length > 8192) {
    return { kind: "denied" };
  }
  try {
    const claims = jwt.decode(token);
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
    if (!client) return { kind: "retry-required" };
    const verified = await client.auth.getUser(token);
    const user = verified.data?.user;
    const meta = user?.app_metadata;
    const phone = input.phone;
    if (
      verified.error ||
      !user ||
      user.id !== claims.sub ||
      user.is_anonymous !== false ||
      (user.phone !== phone && user.phone !== phone.slice(1)) ||
      !user.phone_confirmed_at ||
      !Number.isFinite(Date.parse(user.phone_confirmed_at)) ||
      meta?.role !== "GUEST" ||
      meta.tad_driver_registration !== binding.correlation ||
      meta.entityId != null ||
      meta.tad_onboarding_reservation !== undefined
    ) {
      return { kind: "denied" };
    }

    const scope = {
      key: binding.correlation,
      driverId: "public-driver-onboarding:single-use:v1",
      path: "/onboarding/driver",
      method: "POST",
      requestHash: binding.requestHash,
      isLocked: true,
    };
    return await prisma.$transaction(
      async (tx): Promise<Decision> => {
        await tx.$queryRaw`
          SELECT "key" FROM public.idempotency_keys
          WHERE "key" = ${binding.correlation}
          FOR UPDATE
        `;
        const receipt = await tx.idempotencyKey.findFirst({
          where: scope,
          select: { response: true },
        });
        if (!receipt?.response) return { kind: "denied" };
        const classification = await lockDriverClassification(
          tx,
          user.id,
          binding.correlation,
        );
        if (!classification || classification.state !== "BOUND") {
          return { kind: "denied" };
        }

        // Lock the matching business row until the receipt transition commits.
        // Never infer ownership from a phone number or an untrusted driver ID.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.drivers
          WHERE auth_user_id = ${user.id}
          FOR UPDATE
        `;
        if (locked.length !== 1) return { kind: "denied" };
        const driver = await tx.driver.findUnique({
          where: { authUserId: user.id },
          select: { id: true, authUserId: true, phone: true, status: true },
        });
        if (
          !driver ||
          driver.id !== locked[0].id ||
          driver.id !== classification.entity_id ||
          driver.authUserId !== user.id ||
          driver.phone !== phone ||
          driver.status !== BUSINESS_RULES.STATUS.DRIVER.INITIAL
        ) {
          return { kind: "denied" };
        }

        const linked = JSON.stringify({
          state: "DRIVER_LINKED",
          authUserId: user.id,
          driverId: driver.id,
        });
        const pending = JSON.stringify({
          state: "CLAIMS_PENDING",
          authUserId: user.id,
          driverId: driver.id,
        });
        if (receipt.response === pending) {
          return { kind: "claims-pending", driverId: driver.id };
        }
        if (receipt.response !== linked) return { kind: "denied" };

        const result = await tx.idempotencyKey.updateMany({
          where: { ...scope, response: linked },
          data: { response: pending },
        });
        if (result.count !== 1) {
          throw new Error("Driver activation preparation claim lost");
        }
        return { kind: "claims-pending", driverId: driver.id };
      },
      { isolationLevel: "ReadCommitted" },
    );
  } catch {
    // Unknown commit acknowledgement: recover by reading the same receipt.
    return { kind: "retry-required" };
  }
}
