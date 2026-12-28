import { BadRequestException } from "@nestjs/common";
import { AnalyticsController } from "./analytics.controller";
import { ANALYTICS_MAX_BATCH_SIZE } from "./analytics.service";

describe("Public analytics ingest ACK integrity", () => {
  const ingestEvent = jest.fn();
  const ingestBatchEvents = jest.fn();
  const controller = new AnalyticsController(
    { ingestEvent, ingestBatchEvents } as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    ingestEvent.mockResolvedValue({ id: "synthetic-event" });
    ingestBatchEvents.mockResolvedValue({ count: 1 });
  });

  it.each([
    null,
    undefined,
    {},
    { events: null },
    { events: "not-an-array" },
    { events: { deviceId: "device-1", eventType: "play" } },
    42,
  ])("rejects non-array batches (%p)", async (payload) => {
    await expect(
      controller.ingestBatchEvents(payload as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ingestBatchEvents).not.toHaveBeenCalled();
  });

  it.each(
    [
      [null],
      [42],
      [{}],
      [{ deviceId: "device-1" }],
      [{ deviceId: " ", eventType: "play" }],
      [{ deviceId: "device-1", eventType: "" }],
      [{ deviceId: "device-1", type: "   " }],
      [{ deviceId: "device-1", type: 42, eventType: "play" }],
      [
        { deviceId: "device-1", eventType: "play" },
        { deviceId: "device-2" },
      ],
    ].map((events) => [events]),
  )("rejects invalid batches before writing (%p)", async (payload) => {
    await expect(
      controller.ingestBatchEvents(payload as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ingestBatchEvents).not.toHaveBeenCalled();
  });

  it("rejects oversized raw and wrapped batches", async () => {
    const events = Array.from(
      { length: ANALYTICS_MAX_BATCH_SIZE + 1 },
      (_, index) => ({
        deviceId: `device-${index}`,
        eventType: "play",
      }),
    );

    await expect(controller.ingestBatchEvents(events)).rejects.toThrow(
      "ANALYTICS_BATCH_TOO_LARGE",
    );
    await expect(
      controller.ingestBatchEvents({ events } as never),
    ).rejects.toThrow("ANALYTICS_BATCH_TOO_LARGE");
    expect(ingestBatchEvents).not.toHaveBeenCalled();
  });

  it("accepts valid raw-array offline batches unchanged", async () => {
    const events = [{ deviceId: "device-1", eventType: "play" }];
    await expect(controller.ingestBatchEvents(events)).resolves.toEqual({
      success: true,
    });
    expect(ingestBatchEvents).toHaveBeenCalledTimes(1);
    expect(ingestBatchEvents).toHaveBeenCalledWith(events);
  });

  it("accepts the legacy alias and wrapped offline batches", async () => {
    const events = [{ deviceId: "device-1", type: "play_confirm" }];
    await expect(
      controller.ingestBatchEvents({ events } as never),
    ).resolves.toEqual({ success: true });
    expect(ingestBatchEvents).toHaveBeenCalledWith(events);
  });

  it("accepts explicitly empty no-op batches", async () => {
    await expect(controller.ingestBatchEvents([])).resolves.toEqual({
      success: true,
    });
    await expect(
      controller.ingestBatchEvents({ events: [] }),
    ).resolves.toEqual({ success: true });
    expect(ingestBatchEvents).toHaveBeenCalledTimes(2);
    expect(ingestBatchEvents).toHaveBeenNthCalledWith(1, []);
    expect(ingestBatchEvents).toHaveBeenNthCalledWith(2, []);
  });

  it.each([null, undefined, {}, { deviceId: "device-1" }])(
    "rejects malformed single events (%p)",
    async (payload) => {
      await expect(
        controller.ingestEvent(payload as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ingestEvent).not.toHaveBeenCalled();
    },
  );

  it("preserves valid single-event requests and responses", async () => {
    const event = { deviceId: "device-1", eventType: "low_battery" };
    await expect(controller.ingestEvent(event)).resolves.toEqual({
      success: true,
    });
    expect(ingestEvent).toHaveBeenCalledWith(event);
  });
});
