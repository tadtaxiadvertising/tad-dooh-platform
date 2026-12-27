import { driverProfileSelect } from "../drivers/driver-profile-select";
import { advertiserSafeSelect } from "../advertisers/advertiser-safe-select";
import {
  BadRequestException,
  UnauthorizedException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  BUSINESS_RULES,
  BCRYPT_ROUNDS,
} from "../../common/constants/business-rules";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import * as ts from "typescript";

// Execute the actual method body with isolated collaborators: no Prisma client,
// transport, environment file, or application bootstrap is loaded.
function loadMethod(
  file: string,
  className: string,
  methodName: string,
  globals: Record<string, unknown> = {},
) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const declaration = source.statements.find(
    (node): node is ts.ClassDeclaration =>
      ts.isClassDeclaration(node) && node.name?.text === className,
  );
  const method = declaration?.members.find(
    (member): member is ts.MethodDeclaration =>
      ts.isMethodDeclaration(member) &&
      member.name.getText(source) === methodName,
  );
  if (!method?.body) throw new Error("Regression target method not found");
  const parameters = method.parameters.map((parameter) =>
    ts.factory.updateParameterDeclaration(
      parameter,
      undefined,
      parameter.dotDotDotToken,
      parameter.name,
      parameter.questionToken,
      parameter.type,
      parameter.initializer,
    ),
  );
  const fn = ts.factory.createFunctionDeclaration(
    [ts.factory.createModifier(ts.SyntaxKind.AsyncKeyword)],
    undefined,
    "target",
    undefined,
    parameters,
    method.type,
    method.body,
  );
  const printer = ts.createPrinter();
  const constants = source.statements.filter(
    (statement) =>
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        (declaration) =>
          declaration.name.getText(source) === "mediaAssetSafeSelect",
      ),
  );
  const printed =
    constants
      .map((statement) =>
        printer.printNode(ts.EmitHint.Unspecified, statement, source),
      )
      .join("\n") +
    "\n" +
    printer.printNode(ts.EmitHint.Unspecified, fn, source);
  const compiled = ts.transpileModule(printed, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2021,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  return vm.runInNewContext(compiled + "\ntarget", {
    Buffer,
    BUSINESS_RULES,
    BCRYPT_ROUNDS,
    advertiserSafeSelect,
    driverProfileSelect,
    BadRequestException,
    UnauthorizedException,
    ...globals,
  }) as (this: object, ...args: unknown[]) => Promise<unknown>;
}

describe("existing Prisma profile and receipt contracts", () => {
  it("uses totalAmount as the exact PDF receipt amount and forwards its buffer", async () => {
    const amount = 1500.25;
    const invoice = {
      id: "invoice-1",
      advertiserId: "adv-1",
      totalAmount: amount,
      issueDate: new Date("2026-11-01"),
      dueDate: new Date("2026-11-15"),
      advertiser: {
        companyName: "Example advertiser",
        contactName: "Example contact",
      },
    };
    const pdf = Buffer.from("isolated-pdf");
    const generateTransactionReceiptPDF = jest.fn(
      async (receipt: { amount: number }) => {
        // This is the access made by the real PDF renderer; missing amount throws.
        receipt.amount.toLocaleString();
        expect(receipt.amount).toBe(amount);
        return pdf;
      },
    );
    const sendEmail = jest.fn(async () => ({ success: true }));
    const findUnique = jest.fn(async () => invoice);
    const method = loadMethod(
      path.join(__dirname, "finance.controller.ts"),
      "FinanceController",
      "emailAdvertiserInvoice",
    );
    const result = await method.call(
      {
        prisma: { invoice: { findUnique } },
        invoiceService: { generateTransactionReceiptPDF },
        emailService: { sendEmail },
      },
      "adv-1",
      "invoice-1",
      { email: "recipient@example.test" },
    );
    expect(result).toMatchObject({ success: true });
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "invoice-1", advertiserId: "adv-1" },
      include: {
        advertiser: { select: { companyName: true, contactName: true } },
      },
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "recipient@example.test",
        attachments: [expect.objectContaining({ content: pdf })],
      }),
    );
  });

  it("exports DGII 607 using only the company name and unchanged persisted amounts", async () => {
    const findMany = jest.fn(async () => [
      {
        id: "invoice-fixture",
        advertiserId: "advertiser-fixture",
        advertiser: { companyName: "Fixture company" },
        issueDate: new Date("2026-11-01T12:00:00Z"),
        subtotal: 2500,
        taxAmount: 450,
        totalAmount: 2950,
      },
    ]);
    const sales = jest.fn(async () => []);
    const method = loadMethod(
      path.join(__dirname, "finance.service.ts"),
      "FinanceService",
      "exportDgii607",
    );
    const csv = await method.call(
      {
        prisma: {
          invoice: { findMany },
          financialTransaction: { findMany: sales },
        },
        sanitizeCsvField: (value: unknown) => String(value),
      },
      2026,
    );
    expect(findMany).toHaveBeenCalledWith({
      where: {
        issueDate: { gte: new Date(2026, 0, 1), lt: new Date(2027, 0, 1) },
      },
      include: { advertiser: { select: { companyName: true } } },
      orderBy: { issueDate: "asc" },
    });
    expect(csv).toContain(
      ",2026-11-01,advertiser-fixture,Fixture company,0,2500,450,2950",
    );
  });

  it("selects the advertiser referrer relation and retains its scalar referral id", async () => {
    const advertiser = {
      id: "adv-1",
      referredBy: "driver-referrer",
      status: "ACTIVE",
      campaigns: [],
    };
    const findUnique = jest.fn(
      async (args: { select: Record<string, unknown> }) => {
        expect(args.select).toHaveProperty("referrer", {
          select: { id: true, fullName: true, phone: true },
        });
        expect(args.select).toHaveProperty("referredBy", true);
        expect(args.select).not.toHaveProperty("password");
        return advertiser;
      },
    );
    const method = loadMethod(
      path.join(__dirname, "../advertisers/advertisers.service.ts"),
      "AdvertisersService",
      "getAdminProfile",
    );
    const result = await method.call(
      { prisma: { advertiser: { findUnique } } },
      "adv-1",
    );
    expect(result).toMatchObject({
      referredBy: "driver-referrer",
      activeCampaigns: 0,
    });
  });

  it("sorts contract acceptance history using the persisted timestamp column", async () => {
    const findUnique = jest.fn(
      async (args: {
        select: {
          contractAcceptances: { orderBy: object; take: number };
          referrals?: object;
          referencedDrivers?: object;
        };
      }) => {
        expect(args.select.contractAcceptances).toEqual({
          orderBy: { timestamp: "desc" },
          take: 1,
        });
        expect(args.select).not.toHaveProperty("password");
        expect(args.select).toHaveProperty("referrals");
        expect(args.select).not.toHaveProperty("referencedDrivers");
        return {
          id: "driver-1",
          onboardingStatus: "COMPLETED",
          referrals: [{ id: "referred-driver" }],
        };
      },
    );
    const method = loadMethod(
      path.join(__dirname, "../drivers/drivers.service.ts"),
      "DriversService",
      "getAdminProfile",
    );
    const result = await method.call(
      {
        prisma: {
          driver: { findUnique },
          payrollPayment: { findFirst: jest.fn(async () => null) },
        },
        hasBankAccountConfigured: jest.fn(async () => false),
      },
      "driver-1",
    );
    expect(result).toMatchObject({
      id: "driver-1",
      bankAccountConfigured: false,
      referencedDrivers: [{ id: "referred-driver" }],
    });
  });
});

describe("legacy advertiser reset containment contract", () => {
  it.each([
    "unstructured-verified-value",
    { purpose: "reset" },
    { purpose: "reset", sub: 42 },
    { purpose: "reset", sub: "adv-1" },
  ])(
    "rejects every legacy reset claim before verification, hashing or persistence: %p",
    async (payload) => {
      const update = jest.fn();
      const hash = jest.fn();
      const verify = jest.fn(() => payload);
      const get = jest.fn(() => "isolated-secret");
      const method = loadMethod(
        path.join(__dirname, "../advertisers/advertisers.service.ts"),
        "AdvertisersService",
        "resetPassword",
        { jwt: { verify }, bcrypt: { hash }, ServiceUnavailableException },
      );
      await expect(
        method.call(
          {
            configService: { get },
            logger: { error: jest.fn() },
            prisma: { advertiser: { update } },
          },
          "isolated-token",
          "new-password",
        ),
      ).rejects.toMatchObject({
        status: 503,
        response: { code: "ADVERTISER_PASSWORD_RECOVERY_UNAVAILABLE" },
      });
      expect(get).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(hash).not.toHaveBeenCalled();
    },
  );
});

describe("monthly payroll excludes one-time driver referral commissions", () => {
  it("does not accrue referral bonuses in later periods and preserves paid totals", async () => {
    const driver = {
      id: "driver-fixture",
      fullName: "Fixture driver",
      subscriptionPaid: true,
      subscriptionEnd: null,
      devices: [{ deviceId: "device-fixture" }],
      referrals: [{ id: "pending-referral" }, { id: "activated-referral" }],
    };
    const findDrivers = jest.fn(async () => [driver]);
    const findPayroll = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          driverId: driver.id,
          status: "PAID",
          amount: 1500,
          activeAds: 1,
          gpsPoints: 10,
          penaltyApplied: false,
          penaltyPercentage: 0,
        },
      ]);
    const applyPenaltyLogic = jest.fn(async (_id: string, amount: number) => ({
      amount,
      penaltyApplied: false,
    }));
    const method = loadMethod(
      path.join(__dirname, "finance.service.ts"),
      "FinanceService",
      "calculateMonthlyPayroll",
      {
        throttledMap: async (
          items: unknown[],
          callback: (item: unknown) => Promise<unknown>,
        ) => Promise.all(items.map(callback)),
      },
    );
    const context = {
      PAY_PER_AD: BUSINESS_RULES.DRIVER_RATE_PER_CAMPAIGN_RD,
      logger: { log: jest.fn(), error: jest.fn() },
      payrollAudit: { applyPenaltyLogic },
      prisma: {
        campaign: { findMany: jest.fn(async () => []) },
        driver: { findMany: findDrivers },
        driverLocation: { groupBy: jest.fn(async () => []) },
        playbackEvent: {
          findMany: jest.fn(async () => [
            { deviceId: "device-fixture", videoId: "media-fixture" },
            { deviceId: "device-fixture", videoId: "media-second" },
            { deviceId: "unknown-device", videoId: "media-other" },
            { deviceId: "device-fixture", videoId: "unknown-media" },
          ]),
        },
        media: {
          findMany: jest.fn(async () => [
            { id: "media-fixture", campaign_id: "campaign-fixture" },
            { id: "media-second", campaign_id: "campaign-fixture" },
            { id: "media-other", campaign_id: "campaign-other" },
          ]),
        },
        payrollPayment: { findMany: findPayroll },
      },
    };
    for (const month of [10, 11]) {
      await expect(method.call(context, month, 2026)).resolves.toMatchObject([
        {
          activeAds: 1,
          referralBonus: 0,
          advertiserReferralBonus: 0,
          totalAmount: 500,
          status: "PENDING",
        },
      ]);
    }
    await expect(method.call(context, 9, 2026)).resolves.toMatchObject([
      { totalAmount: 1500, status: "PAID", referralBonus: 0 },
    ]);
    expect(applyPenaltyLogic).toHaveBeenCalledTimes(3);
    expect(applyPenaltyLogic).toHaveBeenCalledWith(driver.id, 500);
    expect(findDrivers).toHaveBeenCalledWith({
      select: expect.not.objectContaining({ referrals: expect.anything() }),
    });
    expect(context.logger.error).not.toHaveBeenCalled();
  });
});

describe("invoice PDF public-storage containment (#726)", () => {
  const uploadBuffer = () =>
    loadMethod(
      path.join(__dirname, "../supabase/supabase.service.ts"),
      "SupabaseService",
      "uploadBuffer",
    );

  it("rejects invoice uploads before creating, uploading or resolving a public bucket", async () => {
    const createBucket = jest.fn();
    const from = jest.fn();
    await expect(
      uploadBuffer().call(
        { supabase: { storage: { createBucket, from } } },
        {
          bucket: "invoices",
          path: "fixture.pdf",
          data: Buffer.from("fixture"),
          contentType: "application/pdf",
        },
      ),
    ).rejects.toThrow("INVOICE_PUBLIC_STORAGE_DISABLED");
    expect(createBucket).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("preserves the existing public media upload contract", async () => {
    const createBucket = jest.fn(async () => ({ error: null }));
    const upload = jest.fn(async () => ({ error: null }));
    const getPublicUrl = jest.fn(() => ({
      data: { publicUrl: "https://fixture.invalid/media" },
    }));
    const from = jest.fn(() => ({ upload, getPublicUrl }));
    const data = Buffer.from("fixture");
    await expect(
      uploadBuffer().call(
        { supabase: { storage: { createBucket, from } } },
        {
          bucket: "campaign-videos",
          path: "fixture.mp4",
          data,
          contentType: "video/mp4",
        },
      ),
    ).resolves.toEqual({
      path: "fixture.mp4",
      publicUrl: "https://fixture.invalid/media",
      size: data.length,
    });
    expect(createBucket).toHaveBeenCalledWith("campaign-videos", {
      public: true,
    });
    expect(upload).toHaveBeenCalledWith("fixture.mp4", data, {
      contentType: "video/mp4",
      upsert: false,
      cacheControl: "3600",
    });
  });

  it("keeps invoice totals and email attachment on the existing guarded fallback", async () => {
    const createBucket = jest.fn();
    const from = jest.fn();
    const pdf = Buffer.from("fixture-pdf");
    const subscription = {
      id: "subscription-fixture",
      advertiserId: "advertiser-fixture",
      numberOfScreens: 3,
      monthlyRate: 2500,
      taxRate: 0.18,
      nextBillingDate: new Date(2026, 10, 15),
      advertiser: {
        companyName: "Fixture",
        email: "fixture@example.invalid",
      },
    };
    const create = jest.fn(async ({ data }) => {
      // A change after issuance must not alter the document's economic terms.
      subscription.numberOfScreens = 8;
      subscription.monthlyRate = 4000;
      subscription.taxRate = 0.075;
      return { id: "invoice-fixture", ...data };
    });
    const generateSubscriptionInvoicePDF = jest.fn(async () => pdf);
    const buildSubscriptionEmailHtml = jest.fn(() => "<p>Fixture</p>");
    const update = jest.fn(async () => ({}));
    const recordWarning = jest.fn(async () => ({}));
    const advance = jest.fn(async () => ({}));
    const sendEmail = jest.fn(async () => ({ success: true }));
    const method = loadMethod(
      path.join(__dirname, "../advertisers/advertiser-billing.service.ts"),
      "AdvertiserBillingService",
      "processSubscriptionBilling",
      { format: () => "20261115" },
    );
    await method.call(
      {
        INVOICES_BUCKET: "invoices",
        logger: { log: jest.fn(), error: jest.fn() },
        prisma: {
          invoice: { create, update },
          systemError: { create: recordWarning },
          advertiserSubscription: { update: advance },
        },
        supabaseService: {
          uploadBuffer: uploadBuffer().bind({
            supabase: { storage: { createBucket, from } },
          }),
        },
        emailService: { sendEmail },
        generateSubscriptionInvoicePDF,
        buildSubscriptionEmailHtml,
      },
      subscription,
    );
    expect(create).toHaveBeenCalledTimes(1);
    const terms = {
      numberOfScreens: 3,
      monthlyRate: 2500,
      taxRate: 0.18,
    };
    const originalInvoice = expect.objectContaining({
      id: "invoice-fixture",
      subtotal: 7500,
      taxAmount: 1350,
      totalAmount: 8850,
    });
    expect(generateSubscriptionInvoicePDF).toHaveBeenCalledWith({
      invoice: originalInvoice,
      advertiser: subscription.advertiser,
      terms,
    });
    expect(buildSubscriptionEmailHtml).toHaveBeenCalledWith(
      subscription.advertiser,
      originalInvoice,
      terms,
    );
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subtotal: 7500,
        taxAmount: 1350,
        totalAmount: 8850,
        status: "PENDING",
      }),
    });
    expect(createBucket).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(recordWarning).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: "BILLING",
        severity: "WARNING",
        message: expect.stringContaining("INVOICE_PUBLIC_STORAGE_DISABLED"),
      }),
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: "invoice-fixture" },
      data: {},
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "fixture@example.invalid",
        attachments: [
          expect.objectContaining({
            content: pdf,
            contentType: "application/pdf",
          }),
        ],
      }),
    );
    expect(advance).toHaveBeenCalledWith({
      where: { id: "subscription-fixture" },
      data: { nextBillingDate: new Date(2026, 11, 15) },
    });
  });

  it.each<[number, string, number]>([
    [0, "0%", 0],
    [0.075, "7.5%", 562.5],
    [0.18, "18%", 1350],
  ])("renders tax rate %s", async (rate, label, tax) => {
    const invoice = {
      id: "invoice-fixture",
      issueDate: new Date("2026-11-15T00:00:00Z"),
      dueDate: new Date("2026-12-15T00:00:00Z"),
      subtotal: 7500,
      taxAmount: tax,
      totalAmount: 7500 + tax,
    };
    const terms = Object.freeze({
      numberOfScreens: 3,
      monthlyRate: 2500,
      taxRate: rate,
    });
    const advertiser = {
      companyName: "Fixture",
      contactName: "Fixture Contact",
      email: "fixture@example.invalid",
    };
    const createPdf = jest.fn((_definition: unknown) => ({
      getBuffer: async () => Buffer.from("fixture-pdf"),
    }));
    const file = path.join(
      __dirname,
      "../advertisers/advertiser-billing.service.ts",
    );
    const pdf = loadMethod(
      file,
      "AdvertiserBillingService",
      "generateSubscriptionInvoicePDF",
      {
        format: () => "fixture-date",
        require: () => ({ setFonts: jest.fn(), createPdf }),
      },
    );
    const email = loadMethod(
      file,
      "AdvertiserBillingService",
      "buildSubscriptionEmailHtml",
      { format: () => "fixture-date" },
    );
    await pdf.call({}, { invoice, advertiser, terms });
    expect(createPdf).toHaveBeenCalledTimes(1);
    const document = JSON.stringify(createPdf.mock.calls[0][0]);
    const html = await email.call({}, advertiser, invoice, terms);
    expect(typeof html).toBe("string");
    for (const rendered of [document, html]) {
      expect(rendered).toContain("ITBIS (" + label + ")");
      expect(rendered).toContain("RD$ " + invoice.taxAmount.toLocaleString());
      expect(rendered).toContain("RD$ " + invoice.totalAmount.toLocaleString());
    }
    expect(document).toContain("3 pantalla(s)");
    expect(document).toContain("RD$ " + terms.monthlyRate.toLocaleString());
  });
});

describe("campaign certificate evidence labels", () => {
  it.each([
    ["downloadCampaignPdf", 7],
    ["emailCampaignReport", 7],
    ["emailInvoice", 7],
    ["downloadCampaignPdf", 0],
    ["emailCampaignReport", 0],
    ["emailInvoice", 0],
  ] as const)(
    "preserves verified count and truthful PDF via %s (%i)",
    async (route, verifiedCount) => {
      const campaign = {
        id: "campaign-fixture",
        name: "Fixture campaign",
        advertiser: "Fixture advertiser",
        media: [{ id: "creative-1" }, { id: "creative-2" }],
        startDate: "2026-12-01",
        endDate: "2026-12-07",
      };
      const pdf = Buffer.from("fixture-pdf");
      const createPdf = jest.fn((_definition: unknown) => ({
        getBuffer: async () => pdf,
      }));
      const render = loadMethod(
        path.join(__dirname, "invoice.service.ts"),
        "InvoiceService",
        "generateCampaignProofOfPlayPDF",
        { pdfmake: { createPdf } },
      );
      const findUnique = jest.fn(async () => campaign);
      const rows = [
        ...Array.from({ length: verifiedCount }, () => ({
          videoId: "creative-1",
          deviceId: "device-1",
          eventType: "play_confirm",
          verified: true,
        })),
        {
          videoId: "creative-2",
          deviceId: "device-2",
          eventType: "play_confirm",
          verified: false,
        },
        {
          videoId: "other-campaign",
          deviceId: "device-3",
          eventType: "play_confirm",
          verified: true,
        },
      ];
      const count = jest.fn(
        async ({
          where,
        }: {
          where: {
            videoId: { in: string[] };
            eventType: string;
            verified: boolean;
          };
        }) =>
          rows.filter(
            (row) =>
              where.videoId.in.includes(row.videoId) &&
              row.eventType === where.eventType &&
              row.verified === where.verified,
          ).length,
      );
      const sendCampaignReport = jest.fn(async () => ({ success: true }));
      const sendInvoice = jest.fn(async () => ({ success: true }));
      const mediaSafeSelect = { id: true };
      const method = loadMethod(
        path.join(__dirname, "finance.controller.ts"),
        "FinanceController",
        route,
        { mediaSafeSelect },
      );
      const context = {
        prisma: { campaign: { findUnique }, playbackEvent: { count } },
        invoiceService: { generateCampaignProofOfPlayPDF: render },
        emailService: { sendCampaignReport, sendInvoice },
      };
      const response = { set: jest.fn(), end: jest.fn() };
      const body = { email: "fixture@example.invalid", amount: 1234 };
      await method.call(
        context,
        campaign.id,
        route === "downloadCampaignPdf" ? response : body,
      );
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: campaign.id },
        include: { media: { select: mediaSafeSelect } },
      });
      expect(count).toHaveBeenCalledTimes(1);
      expect(count).toHaveBeenCalledWith({
        where: {
          videoId: { in: ["creative-1", "creative-2"] },
          eventType: "play_confirm",
          verified: true,
        },
      });
      expect(createPdf).toHaveBeenCalledTimes(1);
      const document = JSON.stringify(createPdf.mock.calls[0][0]);
      expect(document).toContain(
        JSON.stringify([
          "Eventos de reproducción verificados",
          String(verifiedCount),
        ]),
      );
      expect(document).toContain(
        JSON.stringify(["Dispositivos Activos en Campaña", "No verificado"]),
      );
      expect(document).toContain(
        JSON.stringify(["Tasa de Cumplimiento", "No verificada"]),
      );
      expect(document).toContain("PERIODO PROGRAMADO");
      expect(document).toContain("No está limitado al periodo programado");
      expect(document).not.toContain("Impactos Totales (Detección GPS)");
      expect(document).not.toContain('"100%"');
      if (route === "downloadCampaignPdf") {
        expect(response.end).toHaveBeenCalledWith(pdf);
        expect(response.set).toHaveBeenCalledWith({
          "Content-Type": "application/pdf",
          "Content-Disposition":
            "attachment; filename=POP_Fixture campaign.pdf",
          "Content-Length": pdf.length,
        });
      } else if (route === "emailCampaignReport") {
        expect(sendCampaignReport).toHaveBeenCalledWith(
          body.email,
          campaign.advertiser,
          campaign.name,
          pdf,
          undefined,
        );
      } else {
        expect(sendInvoice).toHaveBeenCalledWith(
          body.email,
          campaign.advertiser,
          campaign.name,
          "INV-CAMPAIGN",
          body.amount,
          pdf,
        );
      }
    },
  );
});
