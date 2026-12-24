import { createHash, createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

const namespace = "public-driver-onboarding:single-use:v1";
const path = "/onboarding/driver";
const attemptPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const subjectPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface DriverProvisioningPort {
  /**
   * Trusted adapter only: create a NEW neutral Auth identity, never reuse
   * an existing account or confirm a phone administratively. Correlation
   * belongs in server-owned app_metadata. No automatic provider retry.
   * There is deliberately no real provider adapter in this candidate.
   */
  createNeutralIdentity(input: {
    phone: string;
    password: string;
    correlation: string;
  }): Promise<
    | { kind: "created"; authUserId: string; correlation: string }
    | { kind: "unknown" }
  >;
}

type Input = {
  attemptId: string;
  phone: string;
  fullName: string;
  password: string;
  vehicleModel?: string;
  licensePlate?: string;
};

type Decision = {
  kind: "awaiting-phone-verification" | "reconciliation-required" | "denied";
};

function optionalField(value: unknown): string | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== "string" || value.trim().length > 100) return undefined;
  return value.trim() || null;
}

export type DriverRegistrationForm = Omit<Input, "password">;

/** Shared binding protocol: no credentials and no raw form persistence. */
export function buildDriverRegistrationBinding(
  bindingKey: Buffer,
  input: DriverRegistrationForm,
): { correlation: string; requestHash: string } | null {
  if (
    !input ||
    typeof input.attemptId !== "string" ||
    !attemptPattern.test(input.attemptId) ||
    typeof input.phone !== "string" ||
    !/^\+1(?:809|829|849)[2-9]\d{6}$/.test(input.phone) ||
    typeof input.fullName !== "string" ||
    !input.fullName.trim() ||
    input.fullName.trim().length > 150 ||
    !Buffer.isBuffer(bindingKey) ||
    bindingKey.length < 32
  ) {
    return null;
  }
  const vehicleModel = optionalField(input.vehicleModel);
  const licensePlate = optionalField(input.licensePlate);
  if (vehicleModel === undefined || licensePlate === undefined) {
    return null;
  }
  const correlation = createHash("sha256")
    .update(JSON.stringify([namespace, input.attemptId]))
    .digest("hex");
  const requestHash = createHmac("sha256", bindingKey)
    .update(
      JSON.stringify([
        namespace,
        correlation,
        input.phone,
        input.fullName.trim(),
        vehicleModel,
        licensePlate,
      ]),
    )
    .digest("hex");
  return { correlation, requestHash };
}

/**
 * Unregistered AUTH-003 candidate. A single durable reservation authorizes
 * at most one provider invocation for that attempt. Neither the public
 * attempt ID nor the correlation nor a receipt authorizes account access.
 * Cross-attempt phone uniqueness, abuse limits, real Auth adapter, ownership
 * proof, finalization and claims activation are independent release gates.
 */
export async function beginDriverProvisioning(
  prisma: Pick<PrismaClient, "idempotencyKey">,
  provider: DriverProvisioningPort,
  bindingKey: Buffer,
  input: Input,
): Promise<Decision> {
  if (
    !input ||
    typeof input.password !== "string" ||
    input.password.length < 8 ||
    Buffer.byteLength(input.password, "utf8") > 72
  ) {
    return { kind: "denied" };
  }
  const binding = buildDriverRegistrationBinding(bindingKey, input);
  if (!binding) return { kind: "denied" };
  const { correlation, requestHash } = binding;

  try {
    const reservation = await prisma.idempotencyKey.createMany({
      data: {
        key: correlation,
        driverId: namespace,
        path,
        method: "POST",
        requestHash,
        isLocked: true,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      skipDuplicates: true,
    });
    // Even if the first attempt committed but its ACK was lost, no replay
    // can claim a second provider invocation. Expiry is review-only.
    if (reservation.count !== 1) {
      return { kind: "reconciliation-required" };
    }

    const created = await provider.createNeutralIdentity({
      phone: input.phone,
      password: input.password,
      correlation,
    });
    if (
      created.kind !== "created" ||
      created.correlation !== correlation ||
      !subjectPattern.test(created.authUserId)
    ) {
      return { kind: "reconciliation-required" };
    }

    // Internal evidence of creation only, not ownership or confirmation.
    // Keep the lock until a future verified finalization commits the link.
    const recorded = await prisma.idempotencyKey.updateMany({
      where: {
        key: correlation,
        driverId: namespace,
        path,
        method: "POST",
        requestHash,
        isLocked: true,
        response: null,
      },
      data: {
        response: JSON.stringify({
          state: "AUTH_CREATED",
          authUserId: created.authUserId,
        }),
      },
    });
    return {
      kind:
        recorded.count === 1
          ? "awaiting-phone-verification"
          : "reconciliation-required",
    };
  } catch {
    // Unknown DB/provider outcome: keep evidence, never delete or unlock
    // anything and never issue an automatic second createUser call.
    return { kind: "reconciliation-required" };
  }
}
