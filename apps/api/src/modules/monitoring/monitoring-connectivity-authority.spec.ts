import type { PrismaService } from "../prisma/prisma.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { WhatsAppService } from "../notifications/whatsapp.service";
import { MonitoringService } from "./monitoring.service";

describe("MonitoringService connectivity and authorization separation", () => {
  it("marks stale connectivity offline without changing any administrative status", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 3 });
    const findMany = jest.fn().mockResolvedValue([]);
    const sendMessage = jest.fn().mockResolvedValue(undefined);
    const sendPush = jest.fn().mockResolvedValue(undefined);
    const service = new MonitoringService(
      { device: { updateMany, findMany } } as unknown as PrismaService,
      { sendMessage } as unknown as WhatsAppService,
      { sendPush } as unknown as NotificationsService,
    );

    await service.checkOfflineDevices();

    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(updateMany).toHaveBeenNthCalledWith(1, {
      where: { lastSeen: { lt: expect.any(Date) }, isOnline: true },
      data: { isOnline: false },
    });
    expect(updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        OR: [{ lastSeen: { lt: expect.any(Date) } }, { lastSeen: null }],
        connectivityStatus: { not: "connectivity_issue" },
      },
      data: { connectivityStatus: "connectivity_issue" },
    });
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("keeps pilot alerts based on connectivity instead of blocked status", async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          deviceId: "STI0001",
          taxiNumber: "fixture",
          lastSeen: new Date(0),
        },
      ]);
    const sendMessage = jest.fn().mockResolvedValue(undefined);
    const service = new MonitoringService(
      { device: { updateMany, findMany } } as unknown as PrismaService,
      { sendMessage } as unknown as WhatsAppService,
      { sendPush: jest.fn() } as unknown as NotificationsService,
    );

    await service.checkOfflineDevices();

    expect(findMany).toHaveBeenNthCalledWith(2, {
      where: {
        deviceId: { in: expect.arrayContaining(["STI0001"]) },
        lastSeen: { lt: expect.any(Date) },
        isOnline: false,
      },
      select: { deviceId: true, taxiNumber: true, lastSeen: true },
    });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("STI0001"),
    );
  });
});
