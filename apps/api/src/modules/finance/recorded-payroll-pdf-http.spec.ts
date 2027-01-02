import {
  ConflictException,
  INestApplication,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { randomBytes } from "node:crypto";
import { AddressInfo } from "node:net";
import * as jwt from "jsonwebtoken";
import { AdvertisersService } from "../advertisers/advertisers.service";
import { AdvertiserBillingService } from "../advertisers/advertiser-billing.service";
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

describe("Recorded payroll settlement PDF HTTP", () => {
  let app: INestApplication;
  let base: string;
  const secret = randomBytes(32).toString("hex");
  const committed = committedDriverHttpFixture(secret, "synthetic-user");
  const id = "11111111-1111-4111-8111-111111111111";
  const evidence = {
    payrollId: id,
    driverId: "synthetic-driver",
    month: 11,
    year: 2026,
    amount: 123.45,
    currency: "DOP" as const,
    recordedAt: "2026-12-01T00:00:00.000Z",
    reference: "PAY-2611-33333333-3333-4333-8333-333333333333",
    ledgerId: "22222222-2222-4222-8222-222222222222",
    evidenceType: "RECORDED_PAYROLL_SETTLEMENT" as const,
    bankTransferEvidence: "NOT_ESTABLISHED" as const,
  };
  const read = jest.fn();
  const transport = jest.fn();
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
  const route = "/api/v1/finance/payroll/";
  let pdf: InvoiceService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [FinanceController],
      providers: [
        InvoiceService,
        {
          provide: FinanceService,
          useValue: { getRecordedPayrollSettlement: read },
        },
        { provide: EmailService, useValue: { sendInvoice: transport } },
        {
          provide: WhatsAppService,
          useValue: { sendDriverPaymentConfirm: transport },
        },
        { provide: AdvertiserBillingService, useValue: {} },
        { provide: AdvertisersService, useValue: {} },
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
        { provide: ConfigService, useValue: { get: () => secret } },
        { provide: APP_GUARD, useClass: SupabaseAuthGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    pdf = module.get(InvoiceService);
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
    read.mockResolvedValue(evidence);
  });

  const url = (payrollId: string) => base + route + payrollId + "/recorded.pdf";
  const admin = () => ({ Authorization: "Bearer " + token("ADMIN") });

  it.each([
    ["anonymous", undefined, 401],
    ["driver", "DRIVER", 403],
    ["advertiser", "ADVERTISER", 403],
  ] as const)("rejects %s", async (_name, role, code) => {
    const response = await fetch(url(id), {
      headers: role ? { Authorization: "Bearer " + token(role) } : {},
    });
    expect(response.status).toBe(code);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects malformed UUID before database access", async () => {
    const response = await fetch(url("not-a-uuid"), { headers: admin() });
    expect(response.status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    [404, new NotFoundException()],
    [409, new ConflictException()],
  ])("rejects unavailable evidence with %i", async (status, error) => {
    read.mockRejectedValueOnce(error);
    const response = await fetch(url(id), { headers: admin() });
    expect(response.status).toBe(status);
    const contentType = response.headers.get("content-type");
    expect(contentType).not.toContain("application/pdf");
    expect(transport).not.toHaveBeenCalled();
  });

  it("renders a real PDF only from the recorded evidence", async () => {
    const spy = jest.spyOn(pdf, "generateRecordedPayrollSettlementPDF");
    const pdfmake = require("pdfmake");
    const createPdf = pdfmake.createPdf.bind(pdfmake);
    let definition = "";
    const render = jest
      .spyOn(pdfmake, "createPdf")
      .mockImplementation((...args: unknown[]) => {
        definition = JSON.stringify(args[0]);
        return createPdf(...args);
      });
    try {
      const response = await fetch(url(id) + "?amount=999999", {
        headers: admin(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-type")).toContain("application/pdf");
      const buffer = Buffer.from(await response.arrayBuffer());
      expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
      expect(read).toHaveBeenCalledWith(id);
      expect(spy).toHaveBeenCalledWith(evidence);
      expect(render).toHaveBeenCalledTimes(1);
      expect(definition).toContain("DOP 123.45");
      expect(definition).toContain(evidence.reference);
      expect(definition).toContain("2026-11");
      expect(definition).toContain("NO ACREDITADA");
      expect(definition).toContain("No acredita una transferencia bancaria");
      expect(definition).not.toContain("999999");
      expect(definition).not.toContain("TOTAL A PAGAR");
      expect(transport).not.toHaveBeenCalled();
    } finally {
      render.mockRestore();
      spy.mockRestore();
    }
  });
});
