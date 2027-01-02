import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

/** Canonical read only; the caller controls transaction isolation. */
export async function readRecordedPayrollSettlement(
  tx: Prisma.TransactionClient,
  payrollId: string,
) {
  const payroll = await tx.payrollPayment.findUnique({
    where: { id: payrollId },
  });
  if (!payroll) {
    throw new NotFoundException("Nómina no encontrada.");
  }
  if (
    payroll.status !== "PAID" ||
    !payroll.referenceNum?.trim() ||
    !payroll.paidAt ||
    !Number.isFinite(payroll.paidAt.getTime()) ||
    !Number.isFinite(payroll.amount) ||
    payroll.amount <= 0 ||
    !Number.isInteger(payroll.month) ||
    payroll.month < 1 ||
    payroll.month > 12 ||
    !Number.isInteger(payroll.year) ||
    payroll.year < 1000 ||
    payroll.year > 9999
  ) {
    throw new ConflictException("Nómina sin evidencia válida.");
  }

  const [ledger, referenceCount, wallet] = await Promise.all([
    tx.financialTransaction.findUnique({
      where: { reference: payroll.referenceNum },
    }),
    tx.payrollPayment.count({
      where: { referenceNum: payroll.referenceNum },
    }),
    tx.wallet.findUnique({ where: { driverId: payroll.driverId } }),
  ]);

  if (
    referenceCount !== 1 ||
    !ledger ||
    ledger.entityId !== payroll.driverId ||
    ledger.type !== "OUTGOING" ||
    ledger.category !== "OPEX_DRIVER_PAYOUT" ||
    ledger.status !== "COMPLETED" ||
    ledger.currency !== "DOP" ||
    ledger.amount !== payroll.amount ||
    ledger.netAmount !== payroll.amount ||
    ledger.taxAmount !== 0 ||
    !wallet
  ) {
    throw new ConflictException("Nómina sin ledger consistente.");
  }

  return {
    payrollId: payroll.id,
    driverId: payroll.driverId,
    month: payroll.month,
    year: payroll.year,
    amount: payroll.amount,
    currency: "DOP" as const,
    recordedAt: payroll.paidAt.toISOString(),
    reference: payroll.referenceNum,
    ledgerId: ledger.id,
    evidenceType: "RECORDED_PAYROLL_SETTLEMENT" as const,
    bankTransferEvidence: "NOT_ESTABLISHED" as const,
  };
}
