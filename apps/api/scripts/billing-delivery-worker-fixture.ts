import type { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

// Isolated candidate only. No real transport, storage or NestJS registration.
type Outcome = "SENT" | "NOT_SENT" | "UNKNOWN";
type Snapshot = Readonly<{
  invoiceId: string;
  advertiserId: string;
  numberOfScreens: number;
  monthlyRate: number;
  taxRate: number;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
}>;
type Request = Readonly<{ invoiceId: string; advertiserId: string }>;
type Ports = {
  now: () => Date;
  prepare: (snapshot: Snapshot) => Promise<Buffer>;
  sendOnce: (document: Buffer) => Promise<Outcome>;
};
type Result = "NOT_CLAIMED" | "FENCED" | "PREPARE_FAILED" | Outcome;

async function ownedFixture<T>(
  client: PrismaClient,
  request: Request,
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return client.$transaction(async (tx) => {
    const identity = await tx.$queryRaw<{ db: string; socket: boolean }[]>`
      SELECT current_database() AS db, inet_server_addr() IS NULL AS socket
    `;
    if (
      identity.length !== 1 ||
      identity[0].db !== "tad_billing_identity_fixture" ||
      !identity[0].socket
    ) {
      throw new Error("NOT_ISOLATED_FIXTURE");
    }
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.invoices
      WHERE id = ${request.invoiceId}::uuid
        AND advertiser_id = ${request.advertiserId}::uuid
      FOR SHARE
    `;
    if (rows.length !== 1) throw new Error("INVOICE_UNAVAILABLE");
    return action(tx);
  });
}

function timestamp(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_CLOCK");
  return now.toISOString().slice(0, -1);
}

export async function deliverBillingFixture(
  client: PrismaClient,
  request: Request,
  ports: Ports,
): Promise<Result> {
  const token = randomUUID();
  const snapshot = await ownedFixture(client, request, async (tx) => {
    const claimed = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT public.claim_billing_delivery_fixture(
        ${request.invoiceId}::uuid, ${token}::uuid,
        ${timestamp(ports.now())}::timestamp
      ) AS ok
    `;
    if (claimed[0]?.ok !== true) return null;
    const rows = await tx.$queryRaw<Snapshot[]>`
      SELECT i.id::text AS "invoiceId", i.advertiser_id::text AS "advertiserId",
        d.number_of_screens AS "numberOfScreens", d.monthly_rate AS "monthlyRate",
        d.tax_rate AS "taxRate", i.subtotal, i.tax_amount AS "taxAmount",
        i.total_amount AS "totalAmount"
      FROM public.invoices i JOIN public.billing_delivery_fixture d
        ON d.invoice_id = i.id
      WHERE i.id = ${request.invoiceId}::uuid
        AND i.advertiser_id = ${request.advertiserId}::uuid
    `;
    if (rows.length !== 1) throw new Error("DELIVERY_SNAPSHOT_UNAVAILABLE");
    return Object.freeze(rows[0]);
  });
  if (!snapshot) return "NOT_CLAIMED";

  let document: Buffer;
  try {
    document = await ports.prepare(snapshot);
  } catch {
    // The lease is still CLAIMED. Expiry is safe because send has not begun.
    return "PREPARE_FAILED";
  }

  const started = await ownedFixture(client, request, async (tx) => {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT public.start_billing_send_fixture(
        ${request.invoiceId}::uuid, ${token}::uuid,
        ${timestamp(ports.now())}::timestamp
      ) AS ok
    `;
    return rows[0]?.ok === true;
  });
  if (!started) return "FENCED";

  // Never call an external transport inside a database transaction.
  // An exception or unrecognized response is ambiguous, not proof of failure.
  let outcome: Outcome = "UNKNOWN";
  try {
    const reported = await ports.sendOnce(document);
    if (reported === "SENT" || reported === "NOT_SENT") outcome = reported;
  } catch {
    outcome = "UNKNOWN";
  }

  const acknowledged = await ownedFixture(client, request, async (tx) => {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT public.finish_billing_send_fixture(
        ${request.invoiceId}::uuid, ${token}::uuid,
        ${timestamp(ports.now())}::timestamp, ${outcome}
      ) AS ok
    `;
    return rows[0]?.ok === true;
  });
  // Lost acknowledgement or expired send must not trigger another send.
  return acknowledged ? outcome : "FENCED";
}
