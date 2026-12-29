import { SimulationService } from "../simulation.service";

describe("SimulationService destructive data boundary", () => {
  it.each([0, -1, 1.5, 51, Number.NaN, Infinity])(
    "rejects invalid node count %s before touching state or persistence",
    async (activeNodes) => {
      const clear = jest.fn();
      const service = new SimulationService({
        driverLocation: { deleteMany: clear },
      } as never);

      await expect(
        service.loadScenario({
          name: "invalid",
          activeNodes,
          centerLat: 19.4517,
          centerLng: -70.697,
          radiusKm: 1,
          minSpeed: 1,
          maxSpeed: 2,
          anomalyRate: 0,
        }),
      ).rejects.toThrow();
      expect(clear).not.toHaveBeenCalled();
      expect(service.getState()).toEqual({
        isRunning: false,
        currentScenario: null,
        fleetCount: 0,
      });
    },
  );

  it("deletes only rows explicitly marked as simulated", async () => {
    const prisma = {
      driverLocation: {
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      device: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      driver: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new SimulationService(prisma as never);

    await service.clearTestData();

    expect(prisma.driverLocation.deleteMany).toHaveBeenCalledWith({
      where: { isSimulated: true },
    });
    expect(prisma.device.deleteMany).toHaveBeenCalledWith({
      where: { isSimulated: true },
    });
    expect(prisma.driver.deleteMany).toHaveBeenCalledWith({
      where: { isSimulated: true },
    });
  });

  it("clears prior simulation state before creating scenario fixtures", async () => {
    const calls: string[] = [];
    const prisma = {
      driverLocation: {
        deleteMany: jest.fn(async () => {
          calls.push("delete-locations");
          return { count: 0 };
        }),
      },
      device: {
        deleteMany: jest.fn(async () => {
          calls.push("delete-devices");
          return { count: 0 };
        }),
      },
      driver: {
        deleteMany: jest.fn(async () => {
          calls.push("delete-drivers");
          return { count: 0 };
        }),
        create: jest.fn(async () => {
          calls.push("create-driver");
          return { id: "sim-driver", devices: [{ id: "sim-device" }] };
        }),
      },
    };
    const service = new SimulationService(prisma as never);

    await service.loadScenario({
      name: "test",
      activeNodes: 1,
      centerLat: 19.4517,
      centerLng: -70.697,
      radiusKm: 1,
      minSpeed: 1,
      maxSpeed: 2,
      anomalyRate: 0,
    });

    expect(calls).toEqual([
      "delete-locations",
      "delete-devices",
      "delete-drivers",
      "create-driver",
    ]);
  });
});
