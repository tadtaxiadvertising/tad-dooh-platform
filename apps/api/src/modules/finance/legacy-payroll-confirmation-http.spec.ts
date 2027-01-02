import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { AdvertiserBillingService } from "../advertisers/advertiser-billing.service";
import { AdvertisersService } from "../advertisers/advertisers.service";
import { committedDriverHttpFixture } from "../auth/committed-driver-http.fixture";
import { RolesGuard } from "../auth/guards/roles.guard";
import { SupabaseAuthGuard } from "../auth/guards/supabase-auth.guard";
import { EmailService } from "../notifications/email.service";
import { WhatsAppService } from "../notifications/whatsapp.service";
import { PrismaService } from "../prisma/prisma.service";
import { SupabaseService } from "../supabase/supabase.service";
import { FinanceController } from "./finance.controller";
import { FinanceService } from "./finance.service";
import { InvoiceService } from "./invoice.service";

jest.mock("../../utils/env.util", () => ({
  requireEnv: jest.fn(() => "synthetic-unit-test-only"),
}));

describe("Legacy manual payroll confirmation containment (#1169)", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const email = jest.fn();
  const whatsapp = jest.fn();
  const pdf = jest.fn();
  const settle = jest.fn();
  const read = jest.fn();
  const driverLookup = jest.fn();
  const token = (role: string) =>
    jwt.sign(
      {
        sub: "synthetic-user",
        session_id: "synthetic-session",
        role: "authenticated",
        app_metadata: role === "DRIVER" ? committed.metadata : { role },
      },
      secret,
      { audience: "authenticated", expiresIn: 60 },
    );

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FinanceController],
      providers: [
        {
          provide: FinanceService,
          useValue: {
            getRecordedPayrollSettlement: read,
            processPayment: settle,
          },
        },
        {
          provide: InvoiceService,
          useValue: { generateDriverSettlementPDF: pdf },
        },
        {
          provide: EmailService,
          useValue: { sendDriverPaymentConfirmation: email },
        },
        {
          provide: WhatsAppService,
          useValue: { sendDriverPaymentConfirm: whatsapp },
        },
        { provide: AdvertiserBillingService, useValue: {} },
        { provide: AdvertisersService, useValue: {} },
        {
          provide: PrismaService,
          useValue: {
            driver: { ...committed.driver, findFirst: driverLookup },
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

  const payload = {
    email: "fixture@example.invalid",
    phone: "8095550100",
    driverName: "Synthetic Driver",
    driverId: "synthetic-driver",
    amount: 999999,
    month: "2026-11",
    payrollId: "11111111-1111-4111-8111-111111111111",
  };

  function request(channel: string, role?: string) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (role) headers.Authorization = "Bearer " + token(role);
    const path = "/api/v1/finance/payroll/" + channel + "-confirm";
    return fetch(base + path, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
  }

  describe.each(["email", "whatsapp"])("%s confirmation", (channel) => {
    it.each([
      ["anonymous", undefined, 401],
      ["driver", "DRIVER", 403],
      ["advertiser", "ADVERTISER", 403],
      ["admin", "ADMIN", 409],
    ] as const)("rejects %s", async (_name, role, status) => {
      const response = await request(channel, role);
      expect(response.status).toBe(status);
      if (status === 409) {
        expect(await response.json()).toMatchObject({
          message: "MANUAL_PAYROLL_CONFIRMATION_CANONICAL_DELIVERY_REQUIRED",
        });
        expect(committed.driver.findUnique).not.toHaveBeenCalled();
      }
      expect(email).not.toHaveBeenCalled();
      expect(whatsapp).not.toHaveBeenCalled();
      expect(pdf).not.toHaveBeenCalled();
      expect(settle).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
      expect(driverLookup).not.toHaveBeenCalled();
    });
  });
});
