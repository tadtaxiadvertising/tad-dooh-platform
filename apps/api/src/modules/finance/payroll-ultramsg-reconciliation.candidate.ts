import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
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
  keyId: string;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function hash(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/**
 * LAB ONLY. The fixture supplies synthetic dispatch and recipient evidence.
 * Never establishes a message binding, sends, or releases a reservation.
 * Production needs durable key IDs, authenticated dispatch evidence, scoped
 * provider digests, and a reviewed retention/credential policy.
 */
export async function reconcileBoundUltraMsgObservationLab(
  prisma: Pick<PrismaClient, "$transaction">,
  port: Port,
  keys: Keys,
  input: Input,
) {
  const { claimId, binding, context, keyId } = input;
  if (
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
  const eligibility = await prisma.$transaction(async (tx) => {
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

    const rows = await tx.$queryRaw<
      { recipient_digest: string; provider_message_digest: string }[]
    >`
      SELECT c."recipient_digest", m."provider_message_digest"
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
    return verifyPayrollRecipientFingerprint(
      keys,
      { keyId, digest: rows[0].recipient_digest },
      context,
    );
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
  );
}
