import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { committedDriverHttpFixture } from "../auth/committed-driver-http.fixture";
import { AdvertisersService } from "../advertisers/advertisers.service";
import { RolesGuard } from "../auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../auth/guards/supabase-auth.guard";
import { CampaignService } from "../campaign/campaign.service";
import { FinanceService } from "../finance/finance.service";
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import { DeviceAdminController } from "./device-admin.controller";
import { DeviceService } from "./device.service";

jest.mock("../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Device deletion HTTP containment (isolated)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const findMany = jest.fn();
  const remove = jest.fn();
  const transaction = jest.fn();
  const prisma = {
    driver: committed.driver,
    idempotencyKey: committed.receipt,
    device: { findMany, delete: remove },
    $transaction: transaction,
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
      controllers: [DeviceAdminController],
      providers: [
        DeviceService,
        { provide: PrismaService, useValue: prisma },
        { provide: CampaignService, useValue: {} },
        { provide: FinanceService, useValue: {} },
        { provide: AdvertisersService, useValue: {} },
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

  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([
      { id: "00000000-0000-4000-8000-000000000001", deviceId: "HW-FIXTURE" },
    ]);
  });

  describe.each(["", "/reject"])("DELETE device%s", (suffix) => {
    it.each([
      ["anonymous", undefined, 401],
      ["invalid", "invalid", 401],
      ["expired", token("ADMIN", -60), 401],
      ["driver", token("DRIVER"), 403],
      ["advertiser", token("ADVERTISER"), 403],
      ["admin", token("ADMIN"), 409],
    ])(
      "returns expected status for %s without deletion",
      async (_name, bearer, status) => {
        const response = await fetch(
          base + "/api/v1/devices/HW-FIXTURE" + suffix,
          {
            method: "DELETE",
            headers: bearer ? { Authorization: "Bearer " + bearer } : {},
          },
        );
        expect(response.status).toBe(status);
        expect(remove).not.toHaveBeenCalled();
        expect(transaction).not.toHaveBeenCalled();
        if (status !== 409 || suffix === "/reject") {
          expect(findMany).not.toHaveBeenCalled();
        }
      },
    );
  });
});
