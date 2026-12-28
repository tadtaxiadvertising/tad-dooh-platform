import { BadRequestException } from "@nestjs/common";
import {
  ANALYTICS_MAX_BATCH_SIZE,
  AnalyticsService,
} from "./analytics.service";

describe("AnalyticsService batch limit", () => {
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

  it("rejects oversized direct batches before persistence", async () => {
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
  });

  it("accepts exactly the configured batch limit", async () => {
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
