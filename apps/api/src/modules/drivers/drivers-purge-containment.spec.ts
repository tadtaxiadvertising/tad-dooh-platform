import { ForbiddenException } from "@nestjs/common";
import { DriversService } from "./drivers.service";

describe("Global driver purge containment (#1000)", () => {
  it.each(["production", "development", "test", "staging", "", undefined])(
    "rejects purge without database access in environment %s",
    async (environment) => {
      const access = jest.fn(() => {
        throw new Error("Unexpected database access");
      });
      const prisma = new Proxy({}, { get: access });
      const get = jest.fn().mockReturnValue(environment);
      const service = new DriversService(
        prisma as never,
        { get } as never,
        {} as never,
        {} as never,
      );

      await expect(service.purgeAll()).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.purgeAll()).rejects.toMatchObject({
        message: "PURGE_NOT_ALLOWED",
        status: 403,
      });
      expect(access).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    },
  );
});
