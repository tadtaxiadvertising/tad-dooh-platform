import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { AdvertisersService } from "../../advertisers/advertisers.service";
import { committedDriverHttpFixture } from "../../auth/committed-driver-http.fixture";
import { AdvertiserAccountStatusGuard } from "../../auth/guards/advertiser-account-status.guard";
import { RolesGuard } from "../../auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../../auth/guards/supabase-auth.guard";
import { PrismaService } from "../../prisma/prisma.service";
import { SupabaseService } from "../../supabase/supabase.service";
import { SimulationController } from "../simulation.controller";
import { SimulationService } from "../simulation.service";

jest.mock("../../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Simulation HTTP authorization (isolated)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const write = jest.fn();
  const prisma = {
    driver: { ...committed.driver, deleteMany: write, create: write },
    idempotencyKey: committed.receipt,
    driverLocation: { deleteMany: write, createMany: write },
    device: { deleteMany: write },
    $transaction: write,
  };
  const realService = new SimulationService(prisma as never);
  const service = {
    getState: jest.spyOn(realService, "getState"),
    loadScenario: jest.spyOn(realService, "loadScenario"),
    stopSimulation: jest.spyOn(realService, "stopSimulation"),
    clearTestData: jest.spyOn(realService, "clearTestData"),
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
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }])],
      controllers: [SimulationController],
      providers: [
        { provide: SimulationService, useValue: realService },
        { provide: PrismaService, useValue: prisma },
        { provide: AdvertisersService, useValue: {} },
        {
          provide: SupabaseService,
          useValue: {
            getAnonClient: () => ({
              auth: { getUser: committed.getUser },
            }),
          },
        },
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
        { provide: APP_GUARD, useClass: AdvertiserAccountStatusGuard },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix("api/v1");
    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    base = "http://127.0.0.1:" + address.port + "/api/v1/simulation/";
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    expect(write).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, 51, 1000000, "50", null, true, {}])(
    "rejects invalid scenario node count %j before calling the service",
    async (activeNodes) => {
      const response = await fetch(base + "scenario", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token("ADMIN"),
        },
        body: JSON.stringify({ activeNodes }),
      });
      expect(response.status).toBe(400);
      expect(service.loadScenario).not.toHaveBeenCalled();
    },
  );

  it.each([1, 50])(
    "validates node count %i but refuses unsafe scenario replacement",
    async (activeNodes) => {
      const response = await fetch(base + "scenario", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token("ADMIN"),
        },
        body: JSON.stringify({ activeNodes }),
      });
      expect(response.status).toBe(409);
      expect(service.loadScenario).toHaveBeenCalledWith(
        expect.objectContaining({ activeNodes }),
      );
    },
  );

  describe.each([
    ["GET", "state", "getState", 200],
    ["POST", "scenario", "loadScenario", 409],
    ["POST", "stop", "stopSimulation", 201],
    ["DELETE", "purge", "clearTestData", 409],
  ] as const)("%s /simulation/%s", (method, path, operation, successStatus) => {
    const request = (bearer?: string) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (bearer) headers.Authorization = "Bearer " + bearer;
      return fetch(base + path, {
        method,
        headers,
        body:
          method === "POST" ? JSON.stringify({ activeNodes: 1 }) : undefined,
      });
    };

    it.each([
      ["anonymous", undefined, 401],
      ["invalid JWT", "invalid", 401],
      ["expired JWT", token("ADMIN", -60), 401],
      ["driver", token("DRIVER"), 403],
      ["advertiser", token("ADVERTISER"), 403],
    ] as const)(
      "rejects %s without invoking simulation",
      async (_name, bearer, status) => {
        const response = await request(bearer);
        expect(response.status).toBe(status);
        for (const mock of Object.values(service)) {
          expect(mock).not.toHaveBeenCalled();
        }
      },
    );

    it("enforces the operation boundary for an administrator", async () => {
      const response = await request(token("ADMIN"));
      expect(response.status).toBe(successStatus);
      if (successStatus === 409) {
        expect(await response.json()).toMatchObject({ statusCode: 409 });
      } else {
        expect(await response.json()).toMatchObject({ success: true });
      }
      for (const key of Object.keys(service) as (keyof typeof service)[]) {
        const expected =
          key === operation ||
          (operation === "loadScenario" && key === "clearTestData");
        expect(service[key]).toHaveBeenCalledTimes(expected ? 1 : 0);
      }
    });
  });
});
