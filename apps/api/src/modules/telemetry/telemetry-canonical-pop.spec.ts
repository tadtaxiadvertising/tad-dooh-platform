import { TelemetryService } from "./telemetry.service";

describe("TelemetryService canonical verified Proof of Play", () => {
  const execute = jest.fn();
  const create = jest.fn();
  const query = jest.fn();
  const transaction = jest.fn();
  const makeService = () => {
    const service = new TelemetryService({
      $transaction: transaction,
      $executeRawUnsafe: execute,
      playbackEvent: { create },
    } as never);
    return {
      recordPlayback: (
        data: Parameters<TelemetryService["recordPlayback"]>[0],
      ) => service.recordPlayback(data, "valid-key"),
      recordPlaybackBatch: (
        data: Parameters<TelemetryService["recordPlaybackBatch"]>[0],
      ) => service.recordPlaybackBatch(data, "valid-key"),
    };
  };

  beforeEach(() => {
    jest.resetAllMocks();
    execute.mockResolvedValue(1);
    query.mockImplementation(async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      return sql.includes("public.devices")
        ? [{ authToken: "valid-key" }]
        : [{ id: "VIDEO-1" }];
    });
    transaction.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({ $queryRaw: query, $executeRawUnsafe: execute }),
    );
  });

  it("persists validated END as the canonical verified play_confirm", async () => {
    const result = await makeService().recordPlayback({
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END",
      clientTimestamp: "2026-11-19T17:00:35.000Z",
      verified: true,
    });

    expect(result).toEqual({ success: true, verified: true });
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, deviceId, eventType, videoId, lat, lng, timestamp, verified] =
      execute.mock.calls[0];
    expect(sql).toContain("ON CONFLICT (device_id, video_id, timestamp)");
    expect(sql).toContain("DO UPDATE SET");
    expect(sql).toContain("EXCLUDED.event_type = 'play_confirm'");
    expect(deviceId).toBe("TAD-DEVICE");
    expect(eventType).toBe("play_confirm");
    expect(videoId).toBe("VIDEO-1");
    expect(lat).toBeNull();
    expect(lng).toBeNull();
    expect(timestamp).toEqual(new Date("2026-11-19T17:00:35.000Z"));
    expect(verified).toBe(true);
    expect(create).not.toHaveBeenCalled();
  });

  it("does not transform a START into a billable completion", async () => {
    await makeService().recordPlayback({
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "START",
      verified: true,
    });
    expect(execute.mock.calls[0][2]).toBe("START");
  });

  it("keeps unverified END unverified even when using the canonical event type", async () => {
    await makeService().recordPlayback({
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END",
      verified: false,
    });
    expect(execute.mock.calls[0][2]).toBe("play_confirm");
    expect(execute.mock.calls[0][7]).toBe(false);
  });

  it("prefers END over same-minute START in one batch and acknowledges both", async () => {
    const service = makeService();
    const result = await service.recordPlaybackBatch([
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "START",
        clientTimestamp: "2026-11-19T17:00:05.000Z",
      },
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "END",
        clientTimestamp: "2026-11-19T17:00:35.000Z",
      },
    ]);

    expect(result).toEqual({ processed: 2, rejected: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
    const [sql, ...params] = execute.mock.calls[0];
    expect(sql).toContain("DO UPDATE SET");
    expect(sql).toContain("playback_events.verified = false");
    // One 7-parameter canonical row, never two competing INSERT rows.
    expect(params).toHaveLength(7);
    expect(params[0]).toBe("TAD-DEVICE");
    expect(params[1]).toBe("play_confirm");
    expect(params[2]).toBe("VIDEO-1");
    expect(params[6]).toBe(true);
  });

  it("does not let a later START replace a same-minute verified END", async () => {
    const result = await makeService().recordPlaybackBatch([
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "END",
        clientTimestamp: "2026-11-19T17:00:35.000Z",
      },
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "START",
        clientTimestamp: "2026-11-19T17:00:05.000Z",
      },
    ]);
    expect(result).toEqual({ processed: 2, rejected: 0 });
    expect(execute.mock.calls[0][2]).toBe("play_confirm");
  });

  it("acknowledges already-stored duplicates after a successful idempotent statement", async () => {
    execute.mockResolvedValueOnce(0); // ON CONFLICT, no new row was needed.
    const result = await makeService().recordPlaybackBatch([
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "END",
        clientTimestamp: "2026-11-19T17:00:35.000Z",
      },
    ]);
    expect(result).toEqual({ processed: 1, rejected: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("preserves distinct minute slots while normalizing only completion", async () => {
    const result = await makeService().recordPlaybackBatch([
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "START",
        clientTimestamp: "2026-11-19T17:00:50.000Z",
      },
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "END",
        clientTimestamp: "2026-11-19T17:01:20.000Z",
      },
    ]);
    expect(result).toEqual({ processed: 2, rejected: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
    // Two 7-parameter database rows, because the minute differs.
    expect(execute.mock.calls[0].slice(1)).toHaveLength(14);
    expect(execute.mock.calls[0][2]).toBe("START");
    expect(execute.mock.calls[0][9]).toBe("play_confirm");
  });

  it("rejects the whole batch on an unknown SQL outcome without fallback", async () => {
    const failure = new Error("synthetic SQL error");
    execute.mockRejectedValueOnce(failure);
    const batch = [
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "START" as const,
        clientTimestamp: "2026-11-19T17:00:05.000Z",
      },
      {
        deviceId: "TAD-DEVICE",
        videoId: "VIDEO-1",
        eventType: "END" as const,
        clientTimestamp: "2026-11-19T17:00:35.000Z",
      },
    ];
    const pending = makeService().recordPlaybackBatch(batch);
    await expect(pending).rejects.toBe(failure);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("does not fall back to a different timestamp on single-event failure", async () => {
    const failure = new Error("synthetic DB SQL failure");
    execute.mockRejectedValueOnce(failure);
    const event = {
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END" as const,
      verified: true,
    };
    await expect(makeService().recordPlayback(event)).rejects.toBe(failure);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it("uses one statement across the previous 100-event chunk boundary", async () => {
    const start = new Date("2026-11-19T17:00:05.000Z").getTime();
    const batch = Array.from({ length: 200 }, (_, i) => ({
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "START" as const,
      clientTimestamp: new Date(start + i * 60_000).toISOString(),
    }));
    const result = await makeService().recordPlaybackBatch(batch);
    expect(result).toEqual({ processed: 200, rejected: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0].slice(1)).toHaveLength(1400);
    expect(create).not.toHaveBeenCalled();
  });

  it("collapses the same slot even across the previous chunk boundary", async () => {
    const start = new Date("2026-11-19T17:00:05.000Z").getTime();
    const batch = Array.from({ length: 100 }, (_, i) => ({
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "START" as "START" | "END",
      clientTimestamp: new Date(start + i * 60_000).toISOString(),
    }));
    batch.push({ ...batch[0], eventType: "END" });
    const result = await makeService().recordPlaybackBatch(batch);
    expect(result).toEqual({ processed: 101, rejected: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0].slice(1)).toHaveLength(700);
    expect(execute.mock.calls[0][2]).toBe("play_confirm");
  });

  it("rejects a changed device credential before any canonical write", async () => {
    query.mockResolvedValueOnce([{ authToken: "rotated-key" }]);
    const event = {
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END" as const,
      verified: true,
    };
    await expect(makeService().recordPlayback(event)).rejects.toThrow(
      "PLAYBACK_AUTHORITY_CHANGED",
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects a campaign that is no longer active inside the transaction", async () => {
    query.mockResolvedValueOnce([{ authToken: "valid-key" }]);
    query.mockResolvedValueOnce([]);
    const event = {
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END" as const,
    };
    await expect(makeService().recordPlaybackBatch([event])).rejects.toThrow(
      "PLAYBACK_AUTHORITY_CHANGED",
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
  });

  it("locks device then video and campaign before the canonical write", async () => {
    const event = {
      deviceId: "TAD-DEVICE",
      videoId: "VIDEO-1",
      eventType: "END" as const,
    };
    await makeService().recordPlaybackBatch([event]);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0].join("?")).toContain("FOR SHARE");
    expect(query.mock.calls[1][0].join("?")).toContain("FOR SHARE OF v, c");
    expect(query.mock.invocationCallOrder[1]).toBeLessThan(
      execute.mock.invocationCallOrder[0],
    );
  });
});
