import { Logger, UnauthorizedException } from "@nestjs/common";
import * as bcrypt from "bcrypt";
import * as jwt from "jsonwebtoken";
import { DriversService } from "../drivers.service";

jest.mock("bcrypt", () => ({
  hash: jest.fn().mockResolvedValue("persisted-password-hash"),
  compare: jest.fn(),
}));

describe("DriversService.create response security", () => {
  const persistedDriver = {
    id: "driver-1",
    fullName: "Driver Test",
    phone: "8095550101",
    status: "INITIAL",
    onboardingStatus: "READY",
    subscriptionPaid: false,
    devices: [],
    password: "persisted-password-hash",
  };

  const createService = () => {
    const prisma = {
      driver: {
        create: jest.fn().mockResolvedValue(persistedDriver),
        findUnique: jest.fn(),
      },
      device: {
        update: jest.fn(),
      },
    };

    return {
      service: new DriversService(
        prisma as never,
        { get: jest.fn() } as never,
        {} as never,
        {} as never,
      ),
      prisma,
    };
  };

  it.each([
    ["provided", "SafePassword123!"],
    ["generated", undefined],
  ])(
    "omits password material when the password is %s",
    async (_passwordSource, password) => {
      const { service } = createService();

      const result = await service.create({
        fullName: persistedDriver.fullName,
        phone: persistedDriver.phone,
        password,
        contractAccepted: true,
      });

      expect(result).toEqual(
        expect.objectContaining({
          id: persistedDriver.id,
          fullName: persistedDriver.fullName,
          phone: persistedDriver.phone,
          status: persistedDriver.status,
          onboardingStatus: persistedDriver.onboardingStatus,
          subscriptionPaid: persistedDriver.subscriptionPaid,
          devices: persistedDriver.devices,
        }),
      );
      expect(Object.keys(result)).not.toEqual(
        expect.arrayContaining(["password", "generatedPassword"]),
      );
    },
  );
});

describe("DriversService read response security", () => {
  const persistedDriver = {
    id: "driver-1",
    fullName: "Driver Test",
    phone: "8095550101",
    status: "INITIAL",
    onboardingStatus: "READY",
    subscriptionPaid: false,
    devices: [{ id: "device-1" }],
    subscriptions: [{ id: "subscription-1" }],
    referrals: [],
    referredAdvertisers: [],
    password: "persisted-password-hash",
  };

  const createService = (driver: Record<string, jest.Mock>) => {
    const prisma = {
      driver,
      campaign: {
        count: jest.fn().mockResolvedValue(2),
      },
    };

    return new DriversService(
      prisma as never,
      { get: jest.fn() } as never,
      {} as never,
      {} as never,
    );
  };

  it("omits password from every driver returned by findAll", async () => {
    const service = createService({
      findMany: jest.fn().mockResolvedValue([persistedDriver]),
    });

    const result = await service.findAll();

    expect(result).toEqual([
      expect.objectContaining({
        id: persistedDriver.id,
        fullName: persistedDriver.fullName,
        phone: persistedDriver.phone,
        devices: persistedDriver.devices,
        activeAds: 2,
      }),
    ]);
    expect(Object.keys(result[0])).not.toContain("password");
  });

  it("omits password from findOne while preserving public relations", async () => {
    const service = createService({
      findUnique: jest.fn().mockResolvedValue(persistedDriver),
    });

    const result = await service.findOne(persistedDriver.id);

    expect(result).toEqual(
      expect.objectContaining({
        id: persistedDriver.id,
        fullName: persistedDriver.fullName,
        phone: persistedDriver.phone,
        devices: persistedDriver.devices,
        subscriptions: persistedDriver.subscriptions,
      }),
    );
    expect(Object.keys(result!)).not.toContain("password");
  });

  it("preserves a missing driver result", async () => {
    const service = createService({
      findUnique: jest.fn().mockResolvedValue(null),
    });

    await expect(service.findOne("missing-driver")).resolves.toBeNull();
  });
});

describe("DriversService login contract", () => {
  const secret = "synthetic-driver-login-signing-key";
  const driver = {
    id: "fixture-driver",
    fullName: "Fixture Driver",
    phone: "8095550100",
    status: "PENDIENTE_PAGO",
    password: "fixture-password-hash",
    subscriptionPaid: false,
    contractAccepted: true,
    agreementVersion: "fixture-version",
    onboardingStatus: "PENDING_PAYMENT",
  };

  const createService = () => {
    const prisma = {
      driver: { findUnique: jest.fn().mockResolvedValue(driver) },
      device: { findFirst: jest.fn().mockResolvedValue(null) },
      wallet: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const config = {
      get: jest.fn((key: string) =>
        key === "SUPABASE_JWT_SECRET" ? secret : undefined,
      ),
    };
    return {
      service: new DriversService(
        prisma as never,
        config as never,
        {} as never,
        {} as never,
      ),
      prisma,
    };
  };

  beforeEach(() => {
    (bcrypt.compare as jest.Mock).mockReset().mockResolvedValue(true);
  });

  it("preserves the signed driver identity and onboarding response", async () => {
    const { service, prisma } = createService();
    const response = await service.login(driver.phone, "fixture-password");
    const claims = jwt.verify(response.access_token, secret, {
      algorithms: ["HS256"],
    });
    expect(claims).toMatchObject({
      sub: driver.id,
      phone: driver.phone,
      role: "DRIVER",
      app_metadata: { role: "DRIVER", entityId: driver.id },
    });
    expect(response).toMatchObject({
      driverId: driver.id,
      entityId: driver.id,
      role: "DRIVER",
      subscriptionPaid: false,
      contractAccepted: true,
      onboardingStatus: driver.onboardingStatus,
      deviceId: null,
      bankAccountConfigured: false,
    });
    expect(response).not.toHaveProperty("password");
    expect(bcrypt.compare).toHaveBeenCalledWith(
      "fixture-password",
      driver.password,
    );
    expect(prisma.driver.findUnique).toHaveBeenCalledWith({
      where: { phone: driver.phone },
    });
  });

  it("verifies an actual issued token against the persisted driver identity", async () => {
    const { service, prisma } = createService();
    const response = await service.login(driver.phone, "fixture-password");
    prisma.driver.findUnique.mockClear();
    await expect(
      service.verifyLegacyDriverSession(response.access_token),
    ).resolves.toEqual({
      role: "DRIVER",
      driverId: driver.id,
      status: driver.status,
    });
    expect(prisma.driver.findUnique).toHaveBeenCalledWith({
      where: { id: driver.id },
      select: { id: true, phone: true, status: true },
    });
  });

  it("returns current commercial status without granting business permissions", async () => {
    const { service, prisma } = createService();
    const response = await service.login(driver.phone, "fixture-password");
    for (const status of ["PENDIENTE_PAGO", "OPERATIVO", "BLOQUEADO"]) {
      prisma.driver.findUnique.mockResolvedValueOnce({ ...driver, status });
      await expect(
        service.verifyLegacyDriverSession(response.access_token),
      ).resolves.toEqual({ role: "DRIVER", driverId: driver.id, status });
    }
  });

  it("rejects invalid signatures, expiry and incompatible session purposes before DB access", async () => {
    const { service, prisma } = createService();
    const payload = {
      sub: driver.id,
      phone: driver.phone,
      role: "DRIVER",
      app_metadata: { role: "DRIVER", entityId: driver.id },
    };
    const sign = (extra: Record<string, unknown> = {}) =>
      jwt.sign({ ...payload, ...extra }, secret, { expiresIn: "1h" });
    const invalid = [
      "",
      "fixture-malformed-token",
      "x".repeat(8193),
      jwt.sign(payload, "fixture-different-signing-key", {
        expiresIn: "1h",
      }),
      jwt.sign(payload, secret, { expiresIn: -1 }),
      jwt.sign(payload, secret),
      sign({ role: "ADVERTISER" }),
      sign({ app_metadata: { role: "DRIVER", entityId: "other-driver" } }),
      sign({ type: "pairing" }),
      sign({ purpose: "reset" }),
      sign({ session_id: "fixture-oauth-session" }),
      sign({ aud: "authenticated" }),
      sign({ iss: "fixture-other-issuer" }),
      sign({ phone: "" }),
    ];
    for (const token of invalid) {
      await expect(
        service.verifyLegacyDriverSession(token),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(prisma.driver.findUnique).not.toHaveBeenCalled();
  });

  it("rejects missing or mismatched persisted identities", async () => {
    const { service, prisma } = createService();
    const response = await service.login(driver.phone, "fixture-password");
    for (const current of [
      null,
      { ...driver, id: "other-driver" },
      { ...driver, phone: "8095550102" },
    ]) {
      prisma.driver.findUnique.mockResolvedValueOnce(current);
      await expect(
        service.verifyLegacyDriverSession(response.access_token),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it("does not convert a database failure into a verified identity", async () => {
    const { service, prisma } = createService();
    const response = await service.login(driver.phone, "fixture-password");
    prisma.driver.findUnique.mockRejectedValueOnce(
      new Error("fixture-database-unavailable"),
    );
    await expect(
      service.verifyLegacyDriverSession(response.access_token),
    ).rejects.toThrow("fixture-database-unavailable");
  });

  it("rejects invalid credentials without proceeding to device or wallet lookup", async () => {
    const { service, prisma } = createService();
    (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);
    await expect(
      service.login(driver.phone, "fixture-wrong-password"),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.device.findFirst).not.toHaveBeenCalled();
    expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
  });

  it("logs only a fixed diagnostic when the credential lookup fails", async () => {
    const { service, prisma } = createService();
    const log = jest.spyOn(Logger.prototype, "error");
    log.mockImplementation(() => {});
    try {
      for (const failure of [
        new Error("fixture-sensitive-database-error"),
        "fixture-sensitive-thrown-value",
      ]) {
        prisma.driver.findUnique.mockRejectedValueOnce(failure);
        await expect(
          service.login(driver.phone, "fixture-password"),
        ).rejects.toThrow("No se pudo validar las credenciales");
      }
      expect(log.mock.calls).toEqual([
        ["[DRIVER_LOGIN] DB lookup failed"],
        ["[DRIVER_LOGIN] DB lookup failed"],
      ]);
      expect(bcrypt.compare).not.toHaveBeenCalled();
      expect(prisma.device.findFirst).not.toHaveBeenCalled();
      expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
