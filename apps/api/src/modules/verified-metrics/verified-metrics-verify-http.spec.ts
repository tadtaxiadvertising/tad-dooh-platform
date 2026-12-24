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
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import { VerifiedMetricsController } from "./verified-metrics.controller";
import { VerifiedMetricsService } from "./verified-metrics.service";

jest.mock("../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Manual PoP verification HTTP containment (#1006)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const access = jest.fn(() => {
    throw new Error("Unexpected database access");
  });
  const prisma = {
    playbackEvent: { updateMany: access },
    driver: committed.driver,
    idempotencyKey: {
      findUnique: (args: { where: { key: string } }) =>
        args.where.key === committed.metadata.tad_driver_activation
          ? committed.receipt.findUnique(args)
          : access(),
      create: access,
      update: access,
    },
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
      controllers: [VerifiedMetricsController],
      providers: [
        VerifiedMetricsService,
        { provide: PrismaService, useFactory: () => prisma },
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

  it.each([
    ["anonymous", undefined, 401],
    ["invalid", "invalid", 401],
    ["expired", token("ADMIN", -60), 401],
    ["driver", token("DRIVER"), 403],
    ["advertiser", token("ADVERTISER"), 403],
    ["admin", token("ADMIN"), 409],
    ["admin-new-key", token("ADMIN"), 409],
    ["admin-historical-key", token("ADMIN"), 409],
  ] as const)(
    "rejects %s without database access",
    async (name, bearer, status) => {
      access.mockClear();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (name.startsWith("admin-")) headers["Idempotency-Key"] = name;
      if (bearer) headers.Authorization = "Bearer " + bearer;
      const response = await fetch(base + "/api/v1/verified-metrics/verify", {
        method: "POST",
        body: JSON.stringify({ eventIds: ["evt-1"], verifiedBy: "fixture" }),
        headers,
      });
      expect(response.status).toBe(status);
      if (status === 409) {
        expect(await response.json()).toMatchObject({
          message: "MANUAL_POP_VERIFICATION_DISABLED",
        });
      }
      expect(access).not.toHaveBeenCalled();
    },
  );
});
