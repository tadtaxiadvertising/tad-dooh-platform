import { Reflector } from "@nestjs/core";
import {
  Logger,
  RequestMethod,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  HEADERS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../../auth/decorators/public.decorator";
import { DriversController } from "../drivers.controller";
import { ROLES_KEY, UserRole } from "../../auth/decorators/roles.decorator";
import { DriversService } from "../drivers.service";
import { SystemSettingsService } from "../../system-settings/system-settings.service";
import { PrismaService } from "../../prisma/prisma.service";
import { Test, TestingModule } from "@nestjs/testing";
import type { Request } from "express";
import { Socket } from "node:net";

describe("DriversController Authorization", () => {
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
  });

  it("should enforce ADMIN role on linkActiveAd endpoint", () => {
    const roles = reflector.get<UserRole[]>(
      ROLES_KEY,
      DriversController.prototype.linkActiveAd,
    );
    expect(roles).toBeDefined();
    expect(roles).toEqual([UserRole.ADMIN]);
  });
});

describe("DriversController Error Sanitization", () => {
  let controller: DriversController;
  let moduleRef: TestingModule;
  const originalTabletHubKey = process.env.TABLET_HUB_KEY;
  let mockDriversService: jest.Mocked<
    Pick<
      DriversService,
      "acceptAgreement" | "completeBankSetup" | "getDriverHubData"
    >
  >;
  let mockSystemSettingsService: jest.Mocked<
    Pick<SystemSettingsService, "getDriverAppVersion">
  >;

  beforeEach(async () => {
    mockDriversService = {
      acceptAgreement: jest.fn(),
      completeBankSetup: jest.fn(),
      getDriverHubData: jest.fn(),
    };
    mockSystemSettingsService = {
      getDriverAppVersion: jest.fn(),
    };
    moduleRef = await Test.createTestingModule({
      controllers: [DriversController],
      providers: [
        { provide: DriversService, useValue: mockDriversService },
        { provide: SystemSettingsService, useValue: mockSystemSettingsService },
        { provide: PrismaService, useValue: {} },
      ],
    }).compile();
    controller = moduleRef.get(DriversController);
  });

  afterEach(async () => {
    await moduleRef.close();
    if (originalTabletHubKey === undefined) delete process.env.TABLET_HUB_KEY;
    else process.env.TABLET_HUB_KEY = originalTabletHubKey;
  });

  it("should sanitize raw error message in acceptAgreement", async () => {
    mockDriversService.acceptAgreement.mockRejectedValue(
      new Error("FATAL: connection to server at '10.0.0.5' failed"),
    );

    const dummyReq: Pick<Request, "headers" | "socket"> = {
      headers: {},
      socket: new Socket(),
    };

    await expect(
      controller.acceptAgreement(
        "driver-1",
        { version: "2.0" },
        dummyReq as Request,
      ),
    ).rejects.toThrow("No se pudo procesar la aceptación del contrato.");
  });

  it("should sanitize raw error message in completeBankSetup", async () => {
    mockDriversService.completeBankSetup.mockRejectedValue(
      new Error(
        "PrismaClientKnownRequestError: column users.password does not exist",
      ),
    );

    await expect(controller.completeBankSetup("driver-1")).rejects.toThrow(
      "No se pudo completar la configuración bancaria.",
    );
  });

  it("should sanitize raw error message in getDriverHub", async () => {
    process.env.TABLET_HUB_KEY = "test-tablet-key";
    mockDriversService.getDriverHubData.mockRejectedValue(
      new Error("FATAL DB ERROR: syntax error at line 42"),
    );

    await expect(
      controller.getDriverHub("tablet-1", "test-tablet-key"),
    ).rejects.toThrow("No se pudieron cargar los datos del portal del chofer.");
  });
});

describe("DriversController read-only session verification", () => {
  const verifyLegacyDriverSession = jest.fn();
  const controller = new DriversController(
    { verifyLegacyDriverSession } as unknown as DriversService,
    {} as SystemSettingsService,
  );

  beforeEach(() => {
    verifyLegacyDriverSession.mockReset();
  });

  it("registers a static uncached GET before the dynamic driver route", () => {
    const handler = DriversController.prototype.verifySession;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("session");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(HEADERS_METADATA, handler)).toContainEqual({
      name: "Cache-Control",
      value: "no-store",
    });
    const methods = Object.getOwnPropertyNames(DriversController.prototype);
    expect(methods.indexOf("verifySession")).toBeLessThan(
      methods.indexOf("findOne"),
    );
  });

  it("requires a single explicit bearer before invoking the verifier", async () => {
    for (const header of [
      undefined,
      "",
      "Basic fixture",
      "Bearer ",
      "Bearer fixture extra",
      "Bearer fixture\n",
    ]) {
      await expect(controller.verifySession(header)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
    expect(verifyLegacyDriverSession).not.toHaveBeenCalled();
  });

  it("returns only the verified identity and current account state", async () => {
    const identity = {
      role: "DRIVER",
      driverId: "fixture-driver",
      status: "PENDIENTE_PAGO",
    };
    verifyLegacyDriverSession.mockResolvedValueOnce(identity);
    await expect(
      controller.verifySession("Bearer fixture-token"),
    ).resolves.toEqual(identity);
    expect(verifyLegacyDriverSession).toHaveBeenCalledWith("fixture-token");
  });

  it("preserves identity rejection and sanitizes dependency failure", async () => {
    const log = jest.spyOn(Logger.prototype, "error");
    log.mockImplementation(() => {});
    try {
      verifyLegacyDriverSession.mockRejectedValueOnce(
        new UnauthorizedException("Sesión de conductor inválida."),
      );
      await expect(
        controller.verifySession("Bearer fixture-token"),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(log).not.toHaveBeenCalled();

      verifyLegacyDriverSession.mockRejectedValueOnce(
        new Error("fixture-sensitive-database-error"),
      );
      await expect(
        controller.verifySession("Bearer fixture-token"),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(log.mock.calls).toEqual([
        ["[DRIVER_SESSION] Verification unavailable"],
      ]);
    } finally {
      log.mockRestore();
    }
  });
});
