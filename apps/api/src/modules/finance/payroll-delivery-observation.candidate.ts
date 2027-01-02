import type { Prisma, PrismaClient } from "@prisma/client";

type Reservation = "CLAIMED" | "ACCEPTED" | "UNKNOWN" | "FAILED_DEFINITE";
type Outcome = "ACCEPTED" | "DELIVERED" | "FAILED_DEFINITE";
type Observation = {
  claimId: string;
  providerEventDigest: string;
  providerMessageDigest: string;
  outcome: Outcome;
};
type Result =
  | "recorded"
  | "existing"
  | "conflict"
  | "not-found"
  | "not-terminal";
  "recorded" | "existing" | "conflict" | "not-found" | "not-terminal";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

async function assertLab(tx: Prisma.TransactionClient): Promise<void> {
  const rows = await tx.$queryRaw<{ db: string; socket: boolean }[]>`
    SELECT current_database() AS db, inet_server_addr() IS NULL AS socket
  `;
  if (
    rows.length !== 1 ||
    rows[0].db !== "tad_finance_payroll_fixture" ||
    !rows[0].socket
  ) {
    throw new Error("Refused: isolated payroll fixture required");
  }
}

/**
 * Synthetic observations only; not a provider authentication boundary.
 * Never change the original reservation or authorize another delivery.
 */
export async function appendPayrollDeliveryObservation(
  prisma: Pick<PrismaClient, "$transaction">,
  input: Observation,
): Promise<Result> {
  if (
    !uuid.test(input.claimId) ||
    !digest.test(input.providerEventDigest) ||
    !digest.test(input.providerMessageDigest) ||
    !["ACCEPTED", "DELIVERED", "FAILED_DEFINITE"].includes(input.outcome)
  ) {
    throw new Error("Invalid provider observation candidate");
  }

  return prisma.$transaction(
    async (tx): Promise<Result> => {
      await assertLab(tx);
      const claims = await tx.$queryRaw<{ state: Reservation }[]>`
        SELECT "state" FROM "tad_payroll_delivery_claim_lab"
        WHERE "claim_id" = ${input.claimId}::uuid FOR UPDATE
      `;
      if (claims.length !== 1) return "not-found";
      if (claims[0].state === "CLAIMED") return "not-terminal";

      const previous = await tx.$queryRaw<
        { claim_id: string; outcome: Outcome; provider_message_digest: string }[]
      >`
  return prisma
    .$transaction(
      async (tx): Promise<Result> => {
        await assertLab(tx);
        const claims = await tx.$queryRaw<{ state: Reservation }[]>`
        SELECT "state" FROM "tad_payroll_delivery_claim_lab"
        WHERE "claim_id" = ${input.claimId}::uuid FOR UPDATE
      `;
        if (claims.length !== 1) return "not-found";
        if (claims[0].state === "CLAIMED") return "not-terminal";

        const previous = await tx.$queryRaw<
          {
            claim_id: string;
            outcome: Outcome;
            provider_message_digest: string;
          }[]
        >`
        SELECT o."claim_id", o."outcome", m."provider_message_digest"
        FROM "tad_payroll_delivery_observation_lab" o
        JOIN "tad_payroll_delivery_message_lab" m USING ("claim_id")
        WHERE o."provider_event_digest" = ${input.providerEventDigest}
      `;
      if (previous.length) {
        const row = previous[0];
        return row.claim_id === input.claimId &&
          row.outcome === input.outcome &&
          row.provider_message_digest === input.providerMessageDigest
          ? "existing"
          : "conflict";
      }

      // Roll back tentative message binding if another claim wins an event
      // race. A conflict must not poison the losing claim's message identity.
      await tx.$executeRaw`
        if (previous.length) {
          const row = previous[0];
          return row.claim_id === input.claimId &&
            row.outcome === input.outcome &&
            row.provider_message_digest === input.providerMessageDigest
            ? "existing"
            : "conflict";
        }

        // Roll back tentative message binding if another claim wins an event
        // race. A conflict must not poison the losing claim's message identity.
        await tx.$executeRaw`
        INSERT INTO "tad_payroll_delivery_message_lab"
          ("claim_id", "provider_message_digest")
        VALUES (${input.claimId}::uuid, ${input.providerMessageDigest})
        ON CONFLICT DO NOTHING
      `;
      const bindings = await tx.$queryRaw<{ provider_message_digest: string }[]>`
        const bindings = await tx.$queryRaw<
          { provider_message_digest: string }[]
        >`
        SELECT "provider_message_digest"
        FROM "tad_payroll_delivery_message_lab"
        WHERE "claim_id" = ${input.claimId}::uuid
      `;
      if (
        bindings.length !== 1 ||
        bindings[0].provider_message_digest !== input.providerMessageDigest
      ) {
        return "conflict";
      }
      // A unique violation here aborts the transaction (including a new
      // binding). The outer catch classifies only that constraint violation.
      await tx.$executeRaw`
        if (
          bindings.length !== 1 ||
          bindings[0].provider_message_digest !== input.providerMessageDigest
        ) {
          return "conflict";
        }
        // A unique violation here aborts the transaction (including a new
        // binding). The outer catch classifies only that constraint violation.
        await tx.$executeRaw`
        INSERT INTO "tad_payroll_delivery_observation_lab"
          ("provider_event_digest", "claim_id", "outcome")
        VALUES (${input.providerEventDigest}, ${input.claimId}::uuid,
          ${input.outcome})
      `;
      return "recorded";
    },
    { isolationLevel: "ReadCommitted" },
  ).catch((error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2010" &&
      "meta" in error &&
      typeof error.meta === "object" &&
      error.meta !== null &&
      "code" in error.meta &&
      error.meta.code === "23505"
    ) {
      return "conflict" as const;
    }
    throw error;
  });
        return "recorded";
      },
      { isolationLevel: "ReadCommitted" },
    )
    .catch((error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2010" &&
        "meta" in error &&
        typeof error.meta === "object" &&
        error.meta !== null &&
        "code" in error.meta &&
        error.meta.code === "23505"
      ) {
        return "conflict" as const;
      }
      throw error;
    });
}

/** Read-only projection; observations never release the durable reservation. */
export async function summarizePayrollDeliveryObservation(
  prisma: Pick<PrismaClient, "$transaction">,
  claimId: string,
) {
  if (!uuid.test(claimId)) throw new Error("Invalid claim identity");
  return prisma.$transaction(
    async (tx) => {
      await assertLab(tx);
      const claims = await tx.$queryRaw<{ state: Reservation }[]>`
        SELECT "state" FROM "tad_payroll_delivery_claim_lab"
        WHERE "claim_id" = ${claimId}::uuid
      `;
      if (claims.length !== 1) return null;
      const rows = await tx.$queryRaw<{ outcome: Outcome }[]>`
        SELECT DISTINCT "outcome"
        FROM "tad_payroll_delivery_observation_lab"
        WHERE "claim_id" = ${claimId}::uuid
      `;
      const reservation = claims[0].state;
      const accepted = rows.some((row) => row.outcome === "ACCEPTED");
      const delivered = rows.some((row) => row.outcome === "DELIVERED");
      const failed = rows.some((row) => row.outcome === "FAILED_DEFINITE");
      let observation: Outcome | "NONE" | "CONFLICT" = "NONE";
      if (
        (delivered && failed) ||
        (reservation === "FAILED_DEFINITE" && (accepted || delivered))
      ) {
        observation = "CONFLICT";
      } else if (delivered) {
        observation = "DELIVERED";
      } else if (failed) {
        observation = "FAILED_DEFINITE";
      } else if (accepted) {
        observation = "ACCEPTED";
      }
      return { reservation, observation, resendAllowed: false as const };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
