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
  | { kind: "claims-staged"; driverId: string }
  | { kind: "denied" | "reconciliation-required" };

/**
 * AUTH-009 isolated staging candidate. The pending marker MUST remain
 * present even when DRIVER metadata is staged. No route, marker removal,
 * session issuance or permission release. Do not wire before proving the
 * real provider/RLS boundary and coordinating all competing role writers.
 */
export async function stageDriverClaims(
  provider: Pick<SupabaseService, "createIsolatedAnonClient" | "getClient">,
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
    const authUserId = claims.sub;
    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "reconciliation-required" };

    async function readProof() {
      if (!client || !binding) return null;
      const verified = await client.auth.getUser(token as string);
      const user = verified.data?.user;
      const meta = user?.app_metadata;
      if (
        verified.error ||
        !user ||
        user.id !== authUserId ||
        user.is_anonymous !== false ||
        (user.phone !== input.phone && user.phone !== input.phone.slice(1)) ||
        !user.phone_confirmed_at ||
        !Number.isFinite(Date.parse(user.phone_confirmed_at)) ||
        meta?.tad_driver_registration !== binding.correlation ||
        meta.tad_onboarding_reservation !== undefined
      ) {
        return null;
      }
      if (meta.role === "GUEST" && meta.entityId == null) {
        return { kind: "neutral" } as const;
      }
      if (meta.role === "DRIVER" && typeof meta.entityId === "string") {
        return { kind: "staged", driverId: meta.entityId } as const;
      }
      return null;
    }

    const scope = {
      key: binding.correlation,
      driverId: "public-driver-onboarding:single-use:v1",
      path: "/onboarding/driver",
      method: "POST",
      requestHash: binding.requestHash,
      isLocked: true,
    };
    type Proof = NonNullable<Awaited<ReturnType<typeof readProof>>>;
    type Step = Decision | { kind: "invoke"; driverId: string };

    async function transition(
      proof: Proof,
      allowClaim: boolean,
    ): Promise<Step> {
      return prisma.$transaction(
        async (tx): Promise<Step> => {
          await tx.$queryRaw`
            SELECT "key" FROM public.idempotency_keys
            WHERE "key" = ${scope.key}
            FOR UPDATE
          `;
          const receipt = await tx.idempotencyKey.findFirst({
            where: scope,
            select: { response: true },
          });
          if (!receipt?.response) return { kind: "denied" };
          const classification = await lockDriverClassification(
            tx,
            authUserId,
            scope.key,
          );
          if (!classification || classification.state !== "BOUND") {
            return { kind: "denied" };
          }

          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM public.drivers
            WHERE auth_user_id = ${authUserId}
            FOR UPDATE
          `;
          if (locked.length !== 1) return { kind: "denied" };
          const driver = await tx.driver.findUnique({
            where: { authUserId },
            select: { id: true, authUserId: true, phone: true, status: true },
          });
          if (
            !driver ||
            driver.id !== locked[0].id ||
            driver.id !== classification.entity_id ||
            driver.authUserId !== authUserId ||
            driver.phone !== input.phone ||
            driver.status !== BUSINESS_RULES.STATUS.DRIVER.INITIAL
          ) {
            return { kind: "denied" };
          }
          const driverId = driver.id;
          const record = (state: string) =>
            JSON.stringify({ state, authUserId, driverId });
          const pending = record("CLAIMS_PENDING");
          const unknown = record("CLAIMS_UPDATE_UNKNOWN");
          const staged = record("CLAIMS_STAGED");

          if (proof.kind === "staged") {
            if (proof.driverId !== driverId) return { kind: "denied" };
            if (receipt.response === staged) {
              return { kind: "claims-staged", driverId };
            }
            if (receipt.response !== unknown) return { kind: "denied" };
            const result = await tx.idempotencyKey.updateMany({
              where: { ...scope, response: unknown },
              data: { response: staged },
            });
            if (result.count !== 1) throw new Error("Staging receipt lost");
            return { kind: "claims-staged", driverId };
          }
          if (receipt.response === unknown || receipt.response === staged) {
            return { kind: "reconciliation-required" };
          }
          if (!allowClaim || receipt.response !== pending) {
            return { kind: "denied" };
          }
          const result = await tx.idempotencyKey.updateMany({
            where: { ...scope, response: pending },
            data: { response: unknown },
          });
          if (result.count !== 1) throw new Error("Staging claim lost");
          return { kind: "invoke", driverId };
        },
        { isolationLevel: "ReadCommitted" },
      );
    }

    const proof = await readProof();
    if (!proof) return { kind: "denied" };
    const step = await transition(proof, true);
    if (step.kind !== "invoke") return step;

    // The claim is durable before external I/O. Re-read the provider to
    // avoid knowingly overwriting changed metadata. This is not provider CAS.
    const current = await readProof();
    if (!current || current.kind !== "neutral") {
      return { kind: "reconciliation-required" };
    }
    const update = await provider
      .getClient()
      .auth.admin.updateUserById(authUserId, {
        app_metadata: {
          role: "DRIVER",
          entityId: step.driverId,
          tad_driver_registration: binding.correlation,
        },
      });
    if (update.error) return { kind: "reconciliation-required" };

    // A successful SDK response is not the receipt. Verify provider state
    // independently, then recheck the durable link/status before recording it.
    const after = await readProof();
    if (!after || after.kind !== "staged") {
      return { kind: "reconciliation-required" };
    }
    const result = await transition(after, false);
    return result.kind === "claims-staged"
      ? result
      : { kind: "reconciliation-required" };
  } catch {
    // Do not retry the administrative write on an uncertain outcome.
    return { kind: "reconciliation-required" };
  }
}
