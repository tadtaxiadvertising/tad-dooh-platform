import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";

type Channel = "EMAIL" | "WHATSAPP";
type Outcome = "ACCEPTED" | "UNKNOWN" | "FAILED_DEFINITE";
type State = "CLAIMED" | Outcome;
type ClaimInput = {
  payrollId: string;
  ledgerId: string;
  channel: Channel;
  evidenceDigest: string;
  recipientDigest: string;
  recipientKeyId?: string;
};
type Decision =
  | { kind: "claimed"; claimId: string }
  | { kind: "existing"; state: State }
  | { kind: "conflict" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
 * Isolated fixture candidate, not an authorization or transport API.
 * Production must independently validate evidence and recipient, derive a
 * keyed digest, and review retention and migration. No route may call this.
 */
export async function claimRecordedPayrollDelivery(
  prisma: Pick<PrismaClient, "$transaction">,
  input: ClaimInput,
): Promise<Decision> {
  if (
    !uuid.test(input.payrollId) ||
    !uuid.test(input.ledgerId) ||
    !["EMAIL", "WHATSAPP"].includes(input.channel) ||
    !digest.test(input.evidenceDigest) ||
    !digest.test(input.recipientDigest) ||
    (input.recipientKeyId !== undefined &&
      (typeof input.recipientKeyId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,32}$/.test(input.recipientKeyId)))
  ) {
    throw new Error("Invalid delivery claim candidate");
  }

  return prisma.$transaction(
    async (tx): Promise<Decision> => {
      await assertLab(tx);
      const claimId = randomUUID();
      const inserted = await tx.$queryRaw<{ claim_id: string }[]>`
        INSERT INTO "tad_payroll_delivery_claim_lab"
          ("claim_id", "payroll_id", "ledger_id", "channel",
           "evidence_digest", "recipient_digest", "recipient_key_id")
        VALUES (${claimId}::uuid, ${input.payrollId}::uuid,
          ${input.ledgerId}::uuid, ${input.channel},
          ${input.evidenceDigest}, ${input.recipientDigest}, ${input.recipientKeyId ?? null})
        ON CONFLICT ("payroll_id", "channel") DO NOTHING
        RETURNING "claim_id"
      `;
      if (inserted.length === 1) return { kind: "claimed", claimId };

      // A separate statement under ReadCommitted observes the winning insert.
      const rows = await tx.$queryRaw<
        {
          ledger_id: string;
          evidence_digest: string;
          recipient_digest: string;
          recipient_key_id: string | null;
          state: State;
        }[]
      >`
        SELECT "ledger_id", "evidence_digest", "recipient_digest", "recipient_key_id", "state"
        FROM "tad_payroll_delivery_claim_lab"
        WHERE "payroll_id" = ${input.payrollId}::uuid
          AND "channel" = ${input.channel}
      `;
      if (
        rows.length !== 1 ||
        rows[0].ledger_id !== input.ledgerId.toLowerCase() ||
        rows[0].evidence_digest !== input.evidenceDigest ||
        rows[0].recipient_digest !== input.recipientDigest ||
        rows[0].recipient_key_id !== (input.recipientKeyId ?? null)
      ) {
        return { kind: "conflict" };
      }
      return { kind: "existing", state: rows[0].state };
    },
    { isolationLevel: "ReadCommitted" },
  );
}

/** A recorded outcome cannot grant a second claim, even when uncertain. */
export async function recordPayrollDeliveryOutcome(
  prisma: Pick<PrismaClient, "$transaction">,
  claimId: string,
  outcome: Outcome,
): Promise<"recorded" | "not-claimed"> {
  if (
    !uuid.test(claimId) ||
    !["ACCEPTED", "UNKNOWN", "FAILED_DEFINITE"].includes(outcome)
  ) {
    throw new Error("Invalid delivery outcome candidate");
  }

  return prisma.$transaction(async (tx) => {
    await assertLab(tx);
    const count = await tx.$executeRaw`
      UPDATE "tad_payroll_delivery_claim_lab"
      SET "state" = ${outcome}, "outcome_at" = CURRENT_TIMESTAMP
      WHERE "claim_id" = ${claimId}::uuid AND "state" = 'CLAIMED'
    `;
    return count === 1 ? "recorded" : "not-claimed";
  });
}
