import { INestApplication, RequestMethod } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { committedDriverHttpFixture } from "../modules/auth/committed-driver-http.fixture";
import { AdvertisersService } from "../modules/advertisers/advertisers.service";
import { RolesGuard } from "../modules/auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../modules/auth/guards/supabase-auth.guard";
import { PrismaService } from "../modules/prisma/prisma.service";
import { SupabaseService } from "../modules/supabase/supabase.service";
import { HealthController } from "./health.controller";

describe("Health diagnostics HTTP authorization (isolated)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const metrics = jest.fn();
  const getUser = committed.getUser;
  const client = { auth: { getUser } };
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
      controllers: [HealthController],
      providers: [
        {
          provide: PrismaService,
          useValue: {
            getHealthMetrics: metrics,
            driver: committed.driver,
            idempotencyKey: committed.receipt,
          },
        },
        { provide: AdvertisersService, useValue: {} },
        {
          provide: SupabaseService,
          useValue: { getAnonClient: () => client },
        },
        {
          provide: ConfigService,
          useValue: { get: () => secret },
        },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix("api/v1", {
      exclude: ["health", "health/ready", "health/full"].map((path) => ({
        path,
        method: RequestMethod.GET,
      })),
    });
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    base = "http://127.0.0.1:" + address.port;
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    metrics.mockReset();
    getUser.mockClear();
    metrics.mockResolvedValue({
      connected: true,
      activeConnections: 42,
      masterSyncViewReady: true,
    });
  });

  it.each([
    ["anonymous", undefined, 401],
    ["invalid", "invalid", 401],
    ["expired", token("ADMIN", -60), 401],
    ["driver", token("DRIVER"), 403],
    ["advertiser", token("ADVERTISER"), 403],
  ])("rejects %s before querying metrics", async (_name, bearer, status) => {
    const response = await fetch(base + "/api/v1/health/db", {
      headers: bearer ? { Authorization: "Bearer " + bearer } : {},
    });
    expect(response.status).toBe(status);
    expect(metrics).not.toHaveBeenCalled();
  });

  it("allows an authenticated administrator", async () => {
    const response = await fetch(base + "/api/v1/health/db", {
      headers: { Authorization: "Bearer " + token("ADMIN") },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      connected: true,
      activeConnections: 42,
      masterSyncViewReady: true,
    });
    expect(metrics).toHaveBeenCalledTimes(1);
  });

  it("preserves public probes without exposing connection counts", async () => {
    expect((await fetch(base + "/health")).status).toBe(200);
    expect((await fetch(base + "/health/ready")).status).toBe(200);
    const full = await fetch(base + "/health/full");
    expect(full.status).toBe(200);
    expect((await full.json()).db).toEqual({
      connected: true,
      masterSyncViewReady: true,
    });
    metrics.mockResolvedValue({ connected: false, masterSyncViewReady: false });
    expect((await fetch(base + "/health/ready")).status).toBe(503);
    expect((await fetch(base + "/health")).status).toBe(200);
  });
});
