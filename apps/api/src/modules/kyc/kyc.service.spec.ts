import { KYCService } from "./kyc.service";
import { PrismaService } from "../prisma/prisma.service";
import * as fs from "fs";

describe("KYCService safe fallback", () => {
  const originalApiKey = process.env.KYC_API_KEY;
  let service: KYCService;
  let prisma: {
    driver: {
      findUnique: jest.Mock;
      update: jest.Mock;
    };
  };

  beforeEach(() => {
    jest.spyOn(fs, "existsSync").mockReturnValue(true);
    prisma = {
      driver: {
        findUnique: jest.fn().mockResolvedValue({
          id: "driver-1",
          identidadVehicular: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalApiKey === undefined) {
      delete process.env.KYC_API_KEY;
    } else {
      process.env.KYC_API_KEY = originalApiKey;
    }
  });

  it("keeps a submission pending when no provider key is configured", async () => {
    delete process.env.KYC_API_KEY;
    service = new KYCService(prisma as unknown as PrismaService);

    const result = await service.submit({
      driverId: "driver-1",
      documentType: "CEDULA",
      documentNumber: "00100000000",
    });

    expect(result.status).toBe("PENDING_REVIEW");
    expect(prisma.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "driver-1" },
        data: expect.objectContaining({
          identidadVehicular: expect.objectContaining({
            kyc_status: "PENDING_REVIEW",
          }),
        }),
      }),
    );
  });

  it("does not auto-verify when a key exists but no provider adapter is implemented", async () => {
    process.env.KYC_API_KEY = "configured-but-not-integrated";
    service = new KYCService(prisma as unknown as PrismaService);

    const result = await service.submit({
      driverId: "driver-1",
      documentType: "CEDULA",
      documentNumber: "00100000000",
    });

    expect(result.status).toBe("PENDING_REVIEW");
    expect(result.score).toBeUndefined();
    expect(prisma.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          identidadVehicular: expect.objectContaining({
            kyc_status: "PENDING_REVIEW",
          }),
        }),
      }),
    );
  });
});
