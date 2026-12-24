import type { PrismaClient } from "@prisma/client";
import type { SupabaseService } from "../supabase/supabase.service";
import * as jwt from "jsonwebtoken";
import { lockDriverClassification } from "./driver-subject-classification.candidate";
import { BUSINESS_RULES } from "../../common/constants/business-rules";
import {
  buildDriverRegistrationBinding,
  type DriverRegistrationForm,
} from "./driver-provisioning-reservation.candidate";

const namespace = "public-driver-onboarding:single-use:v1";
const path = "/onboarding/driver";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision =
  | { kind: "linked"; driverId: string }
  | { kind: "denied" | "conflict" | "retry-required" };

/**
 * AUTH-007: isolated successor to the fixture-only constant-marker finalizer.
 * Requires an exact AUTH_CREATED receipt and a fresh confirmed neutral
 * subject. No public route, metadata change or role activation.
 * Canonical uniqueness across legacy writers remains a release gate.
 */
export async function finalizeCorrelatedDriverRegistration(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "$transaction">,
  bindingKey: Buffer,
  form: DriverRegistrationForm,
  token: unknown,
): Promise<Decision> {
  // Take a fixed snapshot of the bound noncredential fields.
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
      driverId: namespace,
      path,
      method: "POST",
      requestHash: binding.requestHash,
      isLocked: true,
    };
    const createdReceipt = JSON.stringify({
      state: "AUTH_CREATED",
      authUserId: user.id,
    });
    const linkedReceipt = (driverId: string) =>
      JSON.stringify({ state: "DRIVER_LINKED", authUserId: user.id, driverId });

    return await prisma.$transaction(
      async (tx): Promise<Decision> => {
        // Serialize only the same registration attempt. A lock alone never
        // authorizes a link; the complete scope and receipt must also match.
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
        if (!classification || classification.state === "REVOKED") {
          return { kind: "conflict" };
        }

        if (receipt.response !== createdReceipt) {
          // Exact replay only. Never attach an existing row to a new attempt.
          const previous = await tx.driver.findUnique({
            where: { authUserId: user.id },
            select: { id: true, phone: true, authUserId: true },
          });
          return previous &&
            previous.phone === phone &&
            previous.authUserId === user.id &&
            classification.state === "BOUND" &&
            classification.entity_id === previous.id &&
            (receipt.response === linkedReceipt(previous.id) ||
              receipt.response ===
                JSON.stringify({
                  state: "CLAIMS_PENDING",
                  authUserId: user.id,
                  driverId: previous.id,
                }))
            ? { kind: "linked", driverId: previous.id }
            : { kind: "conflict" };
        }

        if (
          classification.state !== "PENDING" ||
          classification.entity_id !== null
        ) {
          return { kind: "conflict" };
        }
        const existing = await tx.driver.findUnique({
          where: { authUserId: user.id },
          select: { id: true },
        });
        if (existing) return { kind: "conflict" };
        const matches = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.drivers
          WHERE regexp_replace(phone, '[^0-9]', '', 'g')
            IN (${phone.slice(2)}, ${phone.slice(1)})
          LIMIT 1
        `;
        if (matches.length !== 0) return { kind: "conflict" };

        const vehicleModel = input.vehicleModel?.trim() || null;
        const licensePlate = input.licensePlate?.trim() || null;
        const inserted = await tx.driver.createMany({
          data: {
            fullName: input.fullName.trim(),
            phone,
            authUserId: user.id,
            licensePlate,
            // The declared model is not a taxi plate or a verified KYC claim.
            ...(vehicleModel
              ? {
                  identidadVehicular: {
                    registrationVehicleModel: vehicleModel,
                  },
                }
              : {}),
            status: BUSINESS_RULES.STATUS.DRIVER.INITIAL,
            subscriptionPaid: false,
            contractAccepted: false,
            onboardingStatus:
              BUSINESS_RULES.STATUS.DRIVER.ONBOARDING.TOS_PENDING,
          },
          skipDuplicates: true,
        });
        if (inserted.count !== 1) return { kind: "conflict" };
        const driver = await tx.driver.findUniqueOrThrow({
          where: { authUserId: user.id },
          select: { id: true, phone: true, authUserId: true },
        });
        if (driver.phone !== phone || driver.authUserId !== user.id) {
          throw new Error("Driver link integrity mismatch");
        }

        const bound = await tx.$executeRaw`
          UPDATE public.auth_subject_registry
          SET state = 'BOUND', entity_id = ${driver.id}
          WHERE auth_subject = CAST(${user.id} AS uuid)
            AND origin = 'DRIVER_REGISTRATION'
            AND registration_correlation = ${binding.correlation}
            AND state = 'PENDING' AND entity_id IS NULL
        `;
        if (bound !== 1) throw new Error("Driver classification claim lost");
        const committed = await tx.idempotencyKey.updateMany({
          where: { ...scope, response: createdReceipt },
          data: { response: linkedReceipt(driver.id) },
        });
        if (committed.count !== 1) {
          // Roll back the newly created driver too.
          throw new Error("Driver registration receipt claim lost");
        }
        // Keep the lock and neutral marker until a separate, verified
        // claims-activation contract is implemented.
        return { kind: "linked", driverId: driver.id };
      },
      { isolationLevel: "ReadCommitted" },
    );
  } catch {
    // A lost commit acknowledgement is recovered from the same exact receipt.
    return { kind: "retry-required" };
  }
}
