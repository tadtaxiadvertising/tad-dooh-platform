import { ForbiddenException } from "@nestjs/common";
import type { AuthenticatedRequest } from "../auth/auth.types";
import { UserRole } from "../auth/decorators/roles.decorator";
import { FleetController } from "./fleet.controller";
import { FleetService } from "./fleet.service";

const tenantA = "11111111-1111-4111-8111-111111111111";
const tenantB = "22222222-2222-4222-8222-222222222222";
const deviceA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const deviceB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("FleetService tracking summary tenant scope (#661)", () => {
  function setup() {
    const prisma = {
      device: { findMany: jest.fn() },
      driver: { findMany: jest.fn() },
      driverLocation: { groupBy: jest.fn() },
    };
    const service = new FleetService(
      prisma as unknown as ConstructorParameters<typeof FleetService>[0],
      {} as ConstructorParameters<typeof FleetService>[1],
      {} as ConstructorParameters<typeof FleetService>[2],
    );
    return { prisma, service };
  }

  it.each([
    [tenantA, deviceA, "hardware-a"],
    [tenantB, deviceB, "hardware-b"],
  ])("scopes every GPS read for tenant %s", async (tenant, id, hardware) => {
    const { prisma, service } = setup();
    const timestamp = new Date();
    const selectedDevice = {
      deviceId: hardware,
      taxiNumber: "T-1",
      city: "Santiago",
      batteryLevel: 80,
      lastSeen: timestamp,
    };
    prisma.device.findMany.mockResolvedValue([{ id }]);
    prisma.driver.findMany.mockResolvedValue([
      {
        id: "shared-driver",
        fullName: "Private Name",
        phone: "private-phone",
        taxiPlate: "private-plate",
        subscriptionPaid: true,
        status: "ACTIVE",
        devices: [selectedDevice],
        locations: [{ latitude: 1, longitude: 2, speed: 12, timestamp }],
      },
    ]);
    prisma.driverLocation.groupBy
      .mockResolvedValueOnce([
        { driverId: "shared-driver", _count: { id: 2 }, _avg: { speed: 12 } },
      ])
      .mockResolvedValueOnce([
        { driverId: "shared-driver", _count: { id: 3 } },
      ]);

    const result = await service.getTrackingSummary(tenant);
    expect(prisma.device.findMany).toHaveBeenCalledWith({
      where: {
        campaigns: {
          some: {
            campaign: {
              advertiserId: tenant,
              active: true,
              startDate: { lte: expect.any(Date) },
              endDate: { gte: expect.any(Date) },
            },
          },
        },
      },
      select: { id: true },
    });
    expect(prisma.driver.findMany).toHaveBeenCalledWith({
      where: { devices: { some: { id: { in: [id] } } } },
      include: {
        devices: expect.objectContaining({ where: { id: { in: [id] } } }),
        locations: expect.objectContaining({
          where: { deviceId: { in: [id] } },
          take: 1,
        }),
      },
    });
    expect(prisma.driverLocation.groupBy).toHaveBeenCalledTimes(2);
    for (const [query] of prisma.driverLocation.groupBy.mock.calls) {
      expect(query.where).toMatchObject({
        driverId: { in: ["shared-driver"] },
        deviceId: { in: [id] },
      });
    }
    expect(result).toEqual([
      expect.objectContaining({
        driverName: "Conductor",
        phone: null,
        plate: null,
        status: null,
        subscriptionPaid: null,
        devicesCount: 1,
        device: selectedDevice,
        tracking: expect.objectContaining({
          pointsToday: 2,
          totalPoints: 3,
          avgSpeedToday: 12,
          lastPosition: expect.objectContaining({ lat: 1, lng: 2 }),
        }),
      }),
    ]);
  });

  it("does not query drivers or GPS for an empty authorized scope", async () => {
    const { prisma, service } = setup();
    prisma.device.findMany.mockResolvedValue([]);
    await expect(service.getTrackingSummary(tenantA)).resolves.toEqual([]);
    expect(prisma.driver.findMany).not.toHaveBeenCalled();
    expect(prisma.driverLocation.groupBy).not.toHaveBeenCalled();
  });

  it("preserves unscoped ADMIN reads", async () => {
    const { prisma, service } = setup();
    prisma.driver.findMany.mockResolvedValue([]);
    await expect(service.getTrackingSummary()).resolves.toEqual([]);
    expect(prisma.device.findMany).not.toHaveBeenCalled();
    expect(prisma.driver.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { devices: { some: {} } } }),
    );
  });

  it("rejects a blank scope before accessing the database", async () => {
    const { prisma, service } = setup();
    await expect(service.getTrackingSummary(" ")).rejects.toThrow(
      "ADVERTISER_SCOPE_REQUIRED",
    );
    expect(prisma.device.findMany).not.toHaveBeenCalled();
  });

  it("propagates database and aggregation failures", async () => {
    const { prisma, service } = setup();
    const error = new Error("database unavailable");
    prisma.device.findMany.mockRejectedValueOnce(error);
    await expect(service.getTrackingSummary(tenantA)).rejects.toBe(error);

    prisma.device.findMany.mockResolvedValue([{ id: deviceA }]);
    prisma.driver.findMany.mockResolvedValue([{ id: "shared-driver" }]);
    prisma.driverLocation.groupBy.mockRejectedValue(error);
    await expect(service.getTrackingSummary(tenantA)).rejects.toBe(error);
  });
});

describe("FleetController advertiser scope (#661)", () => {
  function setup() {
    const fleet = {
      getTrackingSummary: jest.fn(),
      getFleetMap: jest.fn(),
    };
    const controller = new FleetController(fleet as unknown as FleetService);
    return { fleet, controller };
  }

  function request(role: string, entityId?: string): AuthenticatedRequest {
    return { user: { role, entityId } } as AuthenticatedRequest;
  }

  it.each([undefined, "", "not-a-uuid"])(
    "rejects invalid advertiser scope %s on all three routes",
    async (entityId) => {
      const { fleet, controller } = setup();
      const req = request(UserRole.ADVERTISER, entityId);
      await expect(controller.getTrackingSummary(req)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(controller.getFleetMap(req)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(controller.getTrackingBaseline(req)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(fleet.getTrackingSummary).not.toHaveBeenCalled();
      expect(fleet.getFleetMap).not.toHaveBeenCalled();
    },
  );

  it("passes only the authenticated advertiser scope; ADMIN is explicit", async () => {
    const { fleet, controller } = setup();
    await controller.getTrackingSummary(request(UserRole.ADVERTISER, tenantA));
    await controller.getTrackingSummary(request(UserRole.ADMIN, tenantB));
    expect(fleet.getTrackingSummary).toHaveBeenNthCalledWith(1, tenantA);
    expect(fleet.getTrackingSummary).toHaveBeenNthCalledWith(2, undefined);
  });
});
