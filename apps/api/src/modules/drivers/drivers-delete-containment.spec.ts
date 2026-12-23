import { ConflictException } from "@nestjs/common";
import { DriversService } from "./drivers.service";

describe("Individual driver deletion containment (#1003)", () => {
  it.each(["driver-fixture", "missing-driver", ""])(
    "rejects deletion without database access for %s",
    async (id) => {
      const access = jest.fn(() => {
        throw new Error("Unexpected database access");
      });
      const prisma = new Proxy({}, { get: access });
      const service = new DriversService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(service.remove(id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      await expect(service.remove(id)).rejects.toMatchObject({
        message: "DRIVER_DELETE_NOT_ALLOWED",
        status: 409,
      });
      expect(access).not.toHaveBeenCalled();
    },
  );
});
