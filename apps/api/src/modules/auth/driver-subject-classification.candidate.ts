import type { Prisma, PrismaClient } from "@prisma/client";

type Scope = {
  key: string;
  driverId: string;
  path: string;
  method: string;
  requestHash: string;
  isLocked: boolean;
};

type SubjectRow = {
  origin: string;
  registration_correlation: string | null;
  state: string;
  entity_id: string | null;
};

/** Candidate only: SQL schema must exist before any invocation. */
export async function lockDriverClassification(
  tx: Prisma.TransactionClient,
  authUserId: string,
  correlation: string,
): Promise<SubjectRow | null> {
  const rows = await tx.$queryRaw<SubjectRow[]>`
    SELECT origin, registration_correlation, state, entity_id
    FROM public.auth_subject_registry
    WHERE auth_subject = CAST(${authUserId} AS uuid)
    FOR UPDATE
  `;
  const row = rows[0];
  return row?.origin === "DRIVER_REGISTRATION" &&
    row.registration_correlation === correlation
    ? row
    : null;
}

/**
 * Commit the provider receipt and immutable subject classification together.
 * Caller must already have exact trusted provider evidence; this function
 * is not an enrollment endpoint and does not authenticate a caller.
 */
export async function recordClassifiedDriverReceipt(
  prisma: Pick<PrismaClient, "$transaction">,
  scope: Scope,
  authUserId: string,
): Promise<boolean> {
  if (
    !/^[a-f0-9]{64}$/.test(scope.key) ||
    !/^[a-f0-9]{64}$/.test(scope.requestHash) ||
    scope.driverId !== "public-driver-onboarding:single-use:v1" ||
    scope.path !== "/onboarding/driver" ||
    scope.method !== "POST" ||
    scope.isLocked !== true ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      authUserId,
    )
  ) {
    return false;
  }
  const response = JSON.stringify({ state: "AUTH_CREATED", authUserId });
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`
        SELECT "key" FROM public.idempotency_keys
        WHERE "key" = ${scope.key} FOR UPDATE
      `;
      const receipt = await tx.idempotencyKey.findFirst({
        where: scope,
        select: { response: true },
      });
      if (
        !receipt ||
        (receipt.response !== null && receipt.response !== response)
      ) {
        return false;
      }
      await tx.$executeRaw`
        INSERT INTO public.auth_subject_registry
          (auth_subject, origin, registration_correlation)
        VALUES (CAST(${authUserId} AS uuid), 'DRIVER_REGISTRATION', ${scope.key})
        ON CONFLICT DO NOTHING
      `;
      const classification = await lockDriverClassification(
        tx,
        authUserId,
        scope.key,
      );
      if (
        !classification ||
        classification.state !== "PENDING" ||
        classification.entity_id !== null
      ) {
        return false;
      }
      if (receipt.response === response) return true;
      const result = await tx.idempotencyKey.updateMany({
        where: { ...scope, response: null },
        data: { response },
      });
      if (result.count !== 1)
        throw new Error("Classification receipt claim lost");
      return true;
    },
    { isolationLevel: "ReadCommitted" },
  );
}
