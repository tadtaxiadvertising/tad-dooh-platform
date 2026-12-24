import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { committedDriverHttpFixture } from "../auth/committed-driver-http.fixture";
import { AdvertisersService } from "../advertisers/advertisers.service";
import { ReferralService } from "../referral/referral.service";
import { PayrollAuditService } from "./payroll-audit.service";
import { SystemSettingsService } from "../system-settings/system-settings.service";
import { RolesGuard } from "../auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../auth/guards/supabase-auth.guard";
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import { DriversController } from "./drivers.controller";
import { DriversService } from "./drivers.service";

jest.mock("../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Individual driver deletion HTTP containment (#1003)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const access = jest.fn(() => {
    throw new Error("Unexpected database access");
  });
  const prisma = {
    driver: { ...committed.driver, delete: access, deleteMany: access },
    idempotencyKey: committed.receipt,
    device: { updateMany: access },
    $transaction: access,
  };
  const token = (role: string, expiresIn = 60) =>
    jwt.sign(
      {
        sub: "synthetic-user",
        session_id: "synthetic-session",
        role: "authenticated",
        app_metadata: role === "DRIVER" ? committed.metadata : { role },
      },
      secret,
      { audience: "authenticated", expiresIn },
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [DriversController],
      providers: [
        DriversService,
        { provide: PrismaService, useFactory: () => prisma },
        { provide: ReferralService, useValue: {} },
        { provide: AdvertisersService, useValue: {} },
        { provide: PayrollAuditService, useValue: {} },
        { provide: SystemSettingsService, useValue: {} },
        {
          provide: SupabaseService,
          useValue: {
            getAnonClient: () => ({
              auth: {
                getUser: committed.getUser,
              },
            }),
          },
        },
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    base = "http://127.0.0.1:" + address.port;
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ["anonymous", undefined, 401],
    ["invalid", "invalid", 401],
    ["expired", token("ADMIN", -60), 401],
    ["driver", token("DRIVER"), 403],
    ["advertiser", token("ADVERTISER"), 403],
    ["admin", token("ADMIN"), 409],
  ] as const)(
    "rejects %s without destructive mutations",
    async (name, bearer, status) => {
      access.mockClear();
      const headers: Record<string, string> = {};
      if (bearer) headers.Authorization = "Bearer " + bearer;
      const response = await fetch(base + "/api/v1/drivers/driver-fixture", {
        method: "DELETE",
        headers,
      });
      expect(response.status).toBe(status);
      if (name === "admin") {
        expect(await response.json()).toMatchObject({
          message: "DRIVER_DELETE_NOT_ALLOWED",
        });
      }
      expect(access).not.toHaveBeenCalled();
    },
  );
});
