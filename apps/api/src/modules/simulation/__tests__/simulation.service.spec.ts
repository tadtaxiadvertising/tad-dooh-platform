import { ConflictException } from "@nestjs/common";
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

  it("refuses purge and scenario replacement without any database writes", async () => {
    const write = jest.fn();
    const prisma = {
      driverLocation: { deleteMany: write, createMany: write },
      device: { deleteMany: write },
      driver: { deleteMany: write, create: write },
      $transaction: write,
    };
    const service = new SimulationService(prisma as never);
    const initialState = service.getState();

    await expect(service.clearTestData()).rejects.toThrow(ConflictException);
    await expect(
      service.loadScenario({
        name: "test",
        activeNodes: 1,
        centerLat: 19.4517,
        centerLng: -70.697,
        radiusKm: 1,
        minSpeed: 1,
        maxSpeed: 2,
        anomalyRate: 0,
      }),
    ).rejects.toThrow(ConflictException);
    await service.handleSimulationTick();

    expect(write).not.toHaveBeenCalled();
    expect(service.getState()).toEqual(initialState);
    await expect(service.stopSimulation()).resolves.toEqual({ success: true });
    expect(write).not.toHaveBeenCalled();
  });
});
