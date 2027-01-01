import { BiController } from "./bi.controller";
import { BiService } from "./bi.service";

describe("BI reconciliation period integrity", () => {
  const driver = { findMany: jest.fn().mockResolvedValue([]) };
  const playbackEvent = { groupBy: jest.fn().mockResolvedValue([]) };
  const financialTransaction = {
    aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
  };
  const reconciliationReport = { upsert: jest.fn() };
  const service = new BiService({
    driver,
    playbackEvent,
    financialTransaction,
    reconciliationReport,
  } as never);
  const controller = new BiController(service);

  beforeEach(() => jest.clearAllMocks());

  it.each([
    "2026-00",
    "2026-13",
    "0000-01",
    "0099-12",
    "2026-1",
    "2026-01\n",
    "",
  ])(
    "rejects invalid period %p before accessing the database",
    async (period) => {
      await expect(
        service.generateReconciliationReport(period),
      ).rejects.toMatchObject({ status: 400 });
      expect(driver.findMany).not.toHaveBeenCalled();
      expect(playbackEvent.groupBy).not.toHaveBeenCalled();
      expect(financialTransaction.aggregate).not.toHaveBeenCalled();
      expect(reconciliationReport.upsert).not.toHaveBeenCalled();
    },
  );

  it.each([null, undefined, {}, { period: 202601 }, { period: ["2026-01"] }])(
    "rejects malformed HTTP body %p",
    async (body) => {
      await expect(
        controller.generateReconciliation(body as never),
      ).rejects.toMatchObject({ status: 400 });
      expect(driver.findMany).not.toHaveBeenCalled();
      expect(reconciliationReport.upsert).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["2024-02", new Date(2024, 1, 1), new Date(2024, 2, 1)],
    ["2026-12", new Date(2026, 11, 1), new Date(2027, 0, 1)],
  ] as const)(
    "uses one half-open local month window for %s",
    async (period, start, nextMonth) => {
      await expect(
        service.generateReconciliationReport(period),
      ).resolves.toEqual({
        period,
        total: 0,
      });
      expect(driver.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            subscriptions: {
              where: {
                startDate: { lt: nextMonth },
                dueDate: { gte: start },
              },
            },
          }),
        }),
      );
      expect(playbackEvent.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            timestamp: { gte: start, lt: nextMonth },
          }),
        }),
      );
      expect(financialTransaction.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: { gte: start, lt: nextMonth },
          }),
        }),
      );
      expect(reconciliationReport.upsert).not.toHaveBeenCalled();
    },
  );
});
