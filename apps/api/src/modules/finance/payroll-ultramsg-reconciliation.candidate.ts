import { createHash } from "node:crypto";
import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import { readRecordedPayrollSettlement } from "./recorded-payroll-evidence";
import { appendPayrollDeliveryObservation } from "./payroll-delivery-observation.candidate";
import { verifyPayrollRecipientFingerprint } from "./payroll-recipient-hmac.candidate";
import { observeUltraMsgPayrollDelivery } from "./payroll-ultramsg-read.candidate";

type Keys = Parameters<typeof verifyPayrollRecipientFingerprint>[0];
type Context = Parameters<typeof verifyPayrollRecipientFingerprint>[2];
type Port = Parameters<typeof observeUltraMsgPayrollDelivery>[0];
type Binding = Parameters<typeof observeUltraMsgPayrollDelivery>[1];
type Input = {
  claimId: string;
  binding: Binding;
  context: Context;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function hash(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * LAB ONLY. The fixture supplies synthetic dispatch and recipient evidence.
 * Never establishes a message binding, sends, or releases a reservation.
 * Production needs authenticated dispatch evidence, scoped
 * provider digests, and a reviewed retention/credential policy.
 */
export async function reconcileBoundUltraMsgObservationLab(
  prisma: Pick<PrismaClient, "$transaction">,
  port: Port,
  keys: Keys,
  input: Input,
) {
  const { claimId, binding, context } = input;
  if (
    "keyId" in input ||
    !uuid.test(claimId) ||
    !uuid.test(context.payrollId) ||
    binding.referenceId !== claimId ||
    binding.phone !== context.phone
  ) {
    return "conflict";
  }

  const messageDigest = hash(
    "fixture-message-v1",
    binding.instanceId,
    binding.messageId,
  );

  // No network call while a transaction or lock is held.
  const checkEligibility = async (
    tx: Prisma.TransactionClient,
    lockEvidence = false,
  ) => {
    const identity = await tx.$queryRaw<{ db: string; socket: boolean }[]>`
      SELECT current_database() AS db, inet_server_addr() IS NULL AS socket
    `;
    if (
      identity.length !== 1 ||
      identity[0].db !== "tad_finance_payroll_fixture" ||
      !identity[0].socket
    ) {
      throw new Error("Refused: isolated payroll fixture required");
    }

    if (lockEvidence) {
      // The append transaction already holds the claim row lock. Protect
      // existing financial evidence until the observation is committed.
      // Wallet existence is sufficient: balance updates remain compatible.
      // This cannot prevent a different payroll from acquiring the same
      // reference; a reviewed uniqueness contract is still required.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT p."id"
        FROM "tad_payroll_delivery_claim_lab" c
        JOIN "payroll_payments" p ON p."id" = c."payroll_id"
        JOIN "financial_transactions" l ON l."id" = c."ledger_id"
        JOIN "wallets" w ON w."driver_id_text_217" = p."driver_id"
        JOIN "tad_payroll_delivery_message_lab" m USING ("claim_id")
        WHERE c."claim_id" = ${claimId}::uuid
          AND p."id" = ${context.payrollId}::uuid
        FOR SHARE OF p, l, m FOR KEY SHARE OF w
      `;
      if (locked.length !== 1) return "conflict";
    }

    const rows = await tx.$queryRaw<
      {
        recipient_digest: string;
        recipient_key_id: string | null;
        evidence_digest: string;
        ledger_id: string;
        provider_message_digest: string;
      }[]
    >`
      SELECT c."recipient_digest", c."recipient_key_id", c."evidence_digest",
        c."ledger_id", m."provider_message_digest"
      FROM "tad_payroll_delivery_claim_lab" c
      JOIN "tad_payroll_delivery_message_lab" m USING ("claim_id")
      JOIN "payroll_payments" p ON p."id" = c."payroll_id"
      WHERE c."claim_id" = ${claimId}::uuid
        AND c."payroll_id" = ${context.payrollId}::uuid
        AND c."channel" = 'WHATSAPP'
        AND c."state" IN ('UNKNOWN', 'ACCEPTED')
        AND p."driver_id" = ${context.driverId}
        AND p."status" = 'PAID'
    `;
    if (
      rows.length !== 1 ||
      rows[0].provider_message_digest !== messageDigest
    ) {
      return "conflict";
    }
    const row = rows[0];
    if (!row.recipient_key_id) return "conflict";
    const recipient = verifyPayrollRecipientFingerprint(
      keys,
      { keyId: row.recipient_key_id, digest: row.recipient_digest },
      context,
    );
    if (recipient !== "matched") return recipient;

    try {
      const evidence = await readRecordedPayrollSettlement(
        tx,
        context.payrollId,
      );
      if (
        evidence.driverId !== context.driverId ||
        evidence.ledgerId !== row.ledger_id ||
        hash("fixture-evidence-v1", evidence) !== row.evidence_digest
      ) {
        return "conflict";
      }
      return "matched";
    } catch (error: unknown) {
      if (
        error instanceof NotFoundException ||
        error instanceof ConflictException
      ) {
        return "conflict";
      }
      throw error;
    }
  };
  const eligibility = await prisma.$transaction((tx) => checkEligibility(tx), {
    isolationLevel: "RepeatableRead",
  });
  if (eligibility !== "matched") return eligibility;

  const result = await observeUltraMsgPayrollDelivery(port, binding);
  if (result.kind !== "observed") return result.kind;
  if (result.observation === "UNKNOWN") return "unknown";

  // A semantic polling observation is not a webhook event ID. Repeated
  // ACCEPTED/DELIVERED states collapse to one row per bound message.
  const eventDigest = hash(
    "fixture-poll-observation-v1",
    messageDigest,
    result.observation,
  );
  return appendPayrollDeliveryObservation(
    prisma,
    {
      claimId,
      providerMessageDigest: messageDigest,
      providerEventDigest: eventDigest,
      outcome: result.observation,
    },
    true,
    async (tx) => (await checkEligibility(tx, true)) === "matched",
  );
}
