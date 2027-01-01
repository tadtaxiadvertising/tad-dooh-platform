import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { AdvertisersService } from "../advertisers/advertisers.service";
import { committedDriverHttpFixture } from "../auth/committed-driver-http.fixture";
import { RolesGuard } from "../auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../auth/guards/supabase-auth.guard";
import { InvoiceService } from "../finance/invoice.service";
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import { SheetsController } from "./sheets.controller";
import { SheetsService } from "./sheets.service";

jest.mock("../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Legacy Sheets settlement PDF containment (#657)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const read = jest.fn();
  const pdf = jest.fn().mockResolvedValue(Buffer.from("synthetic-pdf"));
  const sync = jest.fn();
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
      controllers: [SheetsController],
      providers: [
        {
          provide: SheetsService,
          useValue: { getSecondaryDBData: read, syncAllTables: sync },
        },
        {
          provide: InvoiceService,
          useValue: { generateDriverSettlementPDF: pdf },
        },
        {
          provide: PrismaService,
          useValue: {
            driver: committed.driver,
            idempotencyKey: committed.receipt,
          },
        },
        {
          provide: SupabaseService,
          useValue: {
            getAnonClient: () => ({
              auth: { getUser: committed.getUser },
            }),
          },
        },
        { provide: AdvertisersService, useValue: {} },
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
  });

  it.each([
    ["anonymous", undefined, 401],
    ["invalid", "invalid", 401],
    ["expired", token("ADMIN", -60), 401],
    ["driver", token("DRIVER"), 403],
    ["advertiser", token("ADVERTISER"), 403],
  ] as const)(
    "rejects unauthorized %s requests",
    async (_label, bearer, status) => {
      const response = await fetch(base + "/api/v1/sheets/invoice/synthetic-id", {
        headers: bearer ? { Authorization: "Bearer " + bearer } : {},
      });
      expect(response.status).toBe(status);
      expect(read).not.toHaveBeenCalled();
      expect(pdf).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["unavailable", null],
    ["empty", []],
    ["incomplete", [{ CHOFER: "synthetic-id", TOTAL_PAGAR: 0 }]],
    [
      "ambiguous",
      [{ CHOFER: "synthetic-id A" }, { CHOFER: "synthetic-id B" }],
    ],
    [
      "legacy exact ID",
      [{ ID_CHOFER: "synthetic-id", chofer: "Fixture", ingreso: "120" }],
    ],
  ])("fails closed for %s secondary data", async (_label, rows) => {
    read.mockResolvedValue(rows);
    const response = await fetch(base + "/api/v1/sheets/invoice/synthetic-id", {
      headers: { Authorization: "Bearer " + token("ADMIN") },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).not.toContain(
      "application/pdf",
    );
    expect(await response.json()).toMatchObject({
      message: "DRIVER_SETTLEMENT_CANONICAL_SOURCE_REQUIRED",
    });
    expect(read).not.toHaveBeenCalled();
    expect(pdf).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it("preserves the existing authorized Sheets report endpoint", async () => {
    read.mockResolvedValue([{ CHOFER: "Fixture" }]);
    const response = await fetch(base + "/api/v1/sheets/report", {
      headers: { Authorization: "Bearer " + token("ADMIN") },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ CHOFER: "Fixture" }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(pdf).not.toHaveBeenCalled();
  });
});
