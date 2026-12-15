import type { PrismaClient } from "@prisma/client";

// Candidate only: exercise real Prisma transactions on the isolated #727
// fixture. Not registered in NestJS, and must never run on a live database.
export interface FixtureBillingInput {
  subscriptionId: string;
  advertiserId: string;
  period: Date;
  cutoff: Date;
  invoiceId: string;
}

function nextCycle(period: Date): Date {
  const result = new Date(period);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + 1);
  const last = new Date(result);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  result.setUTCDate(Math.min(day, last.getUTCDate()));
  return result;
}

export async function billSubscriptionPrismaFixture(
  client: PrismaClient,
  input: FixtureBillingInput,
): Promise<{ invoiceId: string; replayed: boolean }> {
  if (
    !Number.isFinite(input.period.getTime()) ||
    !Number.isFinite(input.cutoff.getTime())
  ) {
    throw new Error("INVALID_PERIOD");
  }
  // Explicit UTC wall-clock value for the candidate timestamp(3) column.
  const period = input.period.toISOString().slice(0, -1);
  return client.$transaction(
    async (tx) => {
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
      const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.advertiser_subscriptions
      WHERE id = ${input.subscriptionId}
        AND advertiser_id = ${input.advertiserId}::uuid
      FOR UPDATE
    `;
      if (locked.length !== 1) throw new Error("SUBSCRIPTION_UNAVAILABLE");

      const existing = await tx.$queryRaw<{ id: string; delivery: boolean }[]>`
      SELECT i.id::text AS id,
        EXISTS (SELECT 1 FROM public.billing_delivery_fixture d
                WHERE d.invoice_id = i.id) AS delivery
      FROM public.invoices i
      WHERE i.subscription_id = ${input.subscriptionId}
        AND i.advertiser_id = ${input.advertiserId}::uuid
        AND i.billing_period = ${period}::timestamp(3)
    `;
      if (existing.length === 1) {
        if (!existing[0].delivery)
          throw new Error("DELIVERY_RECONCILIATION_REQUIRED");
        return { invoiceId: existing[0].id, replayed: true };
      }
      if (existing.length > 1) throw new Error("BILLING_IDENTITY_CONFLICT");

      const sub = await tx.advertiserSubscription.findUniqueOrThrow({
        where: { id: input.subscriptionId },
      });
      if (
        sub.status !== "ACTIVE" ||
        sub.nextBillingDate.getTime() !== input.period.getTime() ||
        input.period.getTime() > input.cutoff.getTime()
      ) {
        throw new Error("PERIOD_NOT_ELIGIBLE");
      }
      const subtotal = sub.numberOfScreens * sub.monthlyRate;
      const taxAmount = subtotal * sub.taxRate;
      const dueDate = new Date(input.cutoff);
      dueDate.setUTCDate(dueDate.getUTCDate() + 30);
      const advanced = await tx.advertiserSubscription.updateMany({
        where: {
          id: sub.id,
          advertiserId: input.advertiserId,
          status: "ACTIVE",
          nextBillingDate: input.period,
        },
        data: { nextBillingDate: nextCycle(input.period) },
      });
      if (advanced.count !== 1) throw new Error("PERIOD_NOT_ELIGIBLE");
      const invoice = await tx.invoice.create({
        data: {
          id: input.invoiceId,
          advertiserId: sub.advertiserId,
          issueDate: input.cutoff,
          dueDate,
          subtotal,
          taxAmount,
          totalAmount: subtotal + taxAmount,
          status: "PENDING",
        },
      });
      // Candidate columns are intentionally absent from the production Prisma
      // schema. Tagged, parameterized SQL bridges only the isolated fixture.
      const linked = await tx.$executeRaw`
      UPDATE public.invoices SET subscription_id = ${sub.id},
        billing_period = ${period}::timestamp(3)
      WHERE id = ${invoice.id}::uuid AND advertiser_id = ${sub.advertiserId}::uuid
    `;
      if (linked !== 1) throw new Error("BILLING_IDENTITY_CONFLICT");
      await tx.$executeRaw`
      INSERT INTO public.billing_delivery_fixture
        (invoice_id, status, number_of_screens, monthly_rate, tax_rate)
      VALUES (${invoice.id}::uuid, 'PENDING', ${sub.numberOfScreens}::integer,
        ${sub.monthlyRate}::double precision, ${sub.taxRate}::double precision)
    `;
      return { invoiceId: invoice.id, replayed: false };
    },
    { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 15000 },
  );
}
