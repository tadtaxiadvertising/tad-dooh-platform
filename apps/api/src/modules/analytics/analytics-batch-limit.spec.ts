import { BadRequestException } from "@nestjs/common";
import {
  ANALYTICS_MAX_BATCH_SIZE,
  AnalyticsService,
} from "./analytics.service";

describe("AnalyticsService public batch cardinality", () => {
  const createMany = jest.fn();
  let service: AnalyticsService;

  beforeEach(() => {
    jest.resetAllMocks();
    createMany.mockResolvedValue({ count: 1 });
    service = new AnalyticsService(
      { analyticsEvent: { createMany } } as never,
      {} as never,
    );
  });

  it(
    "rejects oversized direct service batches before allocation or persistence",
    async () => {
      const events = Array.from(
        { length: ANALYTICS_MAX_BATCH_SIZE + 1 },
        (_, index) => ({
          deviceId: `device-${index}`,
          eventType: "play",
        }),
      );

      await expect(service.ingestBatchEvents(events)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.ingestBatchEvents(events)).rejects.toThrow(
        "ANALYTICS_BATCH_TOO_LARGE",
      );
      expect(createMany).not.toHaveBeenCalled();
    },
  );

  it("accepts a batch at the exact configured ceiling", async () => {
    const events = Array.from(
      { length: ANALYTICS_MAX_BATCH_SIZE },
      (_, index) => ({
        deviceId: `device-${index}`,
        eventType: "play",
      }),
    );

    await expect(service.ingestBatchEvents(events)).resolves.toEqual({
      count: ANALYTICS_MAX_BATCH_SIZE,
    });
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data).toHaveLength(
      ANALYTICS_MAX_BATCH_SIZE,
    );
  });
});
