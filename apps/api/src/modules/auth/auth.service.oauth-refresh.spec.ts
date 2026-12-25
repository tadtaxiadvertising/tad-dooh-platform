import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("OAuth exchange claims refresh", () => {
  const subject = "10000000-0000-4000-8000-000000000011";
  const entity = "10000000-0000-4000-8000-000000000012";
  const adminSubject = "10000000-0000-4000-8000-000000000013";
  const sessionId = "10000000-0000-4000-8000-000000000014";
  function signed(metadata: Record<string, unknown>, sub = subject) {
    return jwt.sign(
      {
        sub,
        session_id: sessionId,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: metadata,
      },
      "synthetic-oauth-refresh-only",
      { expiresIn: "5m" },
    );
  }
  function authorizedUser(metadata: Record<string, unknown>) {
    return {
      id: subject,
      email: "adv@example.com",
      is_anonymous: false,
      app_metadata: metadata,
    };
  }
  const authorized = authorizedUser({ role: "ADVERTISER", entityId: entity });
  const getUser = jest.fn();
  const refreshSession = jest.fn();
  const updateUserById = jest.fn();
  const anonClient = { auth: { getUser, refreshSession } };
  const supabase = {
    createIsolatedAnonClient: jest.fn(() => anonClient),
    getClient: jest.fn(() => ({ auth: { admin: { updateUserById } } })),
  };
  const prisma = {
    user: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn() },
    advertiser: { findUnique: jest.fn(), create: jest.fn() },
    idempotencyKey: { findUnique: jest.fn() },
  };
  const service = () => {
    const instance = Object.create(AuthService.prototype) as AuthService;
    Object.assign(instance, {
      prisma,
      supabaseService: supabase,
      logger: {
        log: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
      },
    });
    return instance;
  };
  const dto = {
    access_token: signed({}),
    refresh_token: "old-refresh",
    intended_role: OAuthPortalRole.ADVERTISER,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.driver.findUnique.mockResolvedValue(null);
    getUser.mockResolvedValue({
      data: {
        user: authorizedUser({}),
      },
      error: null,
    });
    prisma.advertiser.findUnique.mockResolvedValue({
      id: entity,
      email: "adv@example.com",
      contactName: "Advertiser",
      status: "PENDING_REVIEW",
    });
    updateUserById.mockImplementation(async (_id, { app_metadata }) => {
      getUser.mockResolvedValue({
        data: { user: authorizedUser(app_metadata) },
        error: null,
      });
      return { error: null };
    });
  });

  it("rejects an OAuth exchange when updated claims cannot be refreshed", async () => {
    refreshSession.mockResolvedValue({
      data: { session: null },
      error: new Error("unavailable"),
    });
    await expect(service().exchangeOAuth(dto)).rejects.toMatchObject({
      status: 403,
    });
    expect(updateUserById).toHaveBeenCalledTimes(1);
  });

  it("rejects when Supabase refuses to update claims", async () => {
    updateUserById.mockResolvedValue({ error: new Error("denied") });
    await expect(service().exchangeOAuth(dto)).rejects.toMatchObject({
      status: 403,
    });
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it("returns only refreshed credentials when claims change", async () => {
    const access = signed(authorized.app_metadata);
    refreshSession.mockResolvedValue({
      data: {
        user: authorized,
        session: {
          user: authorized,
          access_token: access,
          refresh_token: "fresh-refresh",
        },
      },
      error: null,
    });
    const result = await service().exchangeOAuth(dto);
    expect(result.access_token).toBe(access);
    expect(result.refresh_token).toBe("fresh-refresh");
  });

  it("does not require refresh when verified claims already match", async () => {
    getUser.mockResolvedValue({
      data: {
        user: {
          id: subject,
          email: "adv@example.com",
          is_anonymous: false,
          app_metadata: { role: "ADVERTISER", entityId: entity },
        },
      },
      error: null,
    });
    const access = signed(authorized.app_metadata);
    const result = await service().exchangeOAuth({
      access_token: access,
      intended_role: OAuthPortalRole.ADVERTISER,
    });
    expect(result.access_token).toBe(access);
    expect(updateUserById).not.toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
  });
  const correlation = "a".repeat(64);
  const committed = {
    driverId: "public-advertiser-onboarding:single-use:v1",
    path: "/onboarding/advertiser",
    method: "POST",
    isLocked: false,
    response: JSON.stringify({
      state: "COMMITTED",
      authUserId: subject,
      advertiserId: entity,
      campaignId: "camp-1",
    }),
  };

  function correlatedIdentity() {
    getUser.mockResolvedValue({
      data: {
        user: {
          id: subject,
          email: "adv@example.com",
          is_anonymous: false,
          app_metadata: {
            role: "ADVERTISER",
            entityId: entity,
            tad_onboarding_reservation: correlation,
          },
        },
      },
      error: null,
    });
  }

  it("does not auto-create an advertiser when a correlated registration lacks a profile", async () => {
    correlatedIdentity();
    prisma.advertiser.findUnique.mockResolvedValue(null);
    await expect(service().exchangeOAuth(dto)).rejects.toMatchObject({
      status: 403,
      response: {
        code: "ADVERTISER_REGISTRATION_RECONCILIATION_REQUIRED",
      },
    });
    expect(prisma.advertiser.create).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...committed, isLocked: true },
    { ...committed, driverId: "other-namespace" },
    { ...committed, response: "{broken" },
    {
      ...committed,
      response: JSON.stringify({
        state: "COMMITTED",
        authUserId: "another-auth",
        advertiserId: entity,
      }),
    },
    {
      ...committed,
      response: JSON.stringify({
        state: "COMMITTED",
        authUserId: subject,
        advertiserId: "another-advertiser",
      }),
    },
  ])(
    "denies unconfirmed or mismatched correlated exchange (%p)",
    async (row) => {
      correlatedIdentity();
      prisma.idempotencyKey.findUnique.mockResolvedValue(row);
      await expect(service().exchangeOAuth(dto)).rejects.toMatchObject({
        status: 403,
      });
      expect(prisma.advertiser.create).not.toHaveBeenCalled();
      expect(updateUserById).not.toHaveBeenCalled();
      expect(refreshSession).not.toHaveBeenCalled();
    },
  );

  it("allows the matching committed correlated advertiser", async () => {
    correlatedIdentity();
    prisma.idempotencyKey.findUnique.mockResolvedValue(committed);
    const access = signed({
      role: "ADVERTISER",
      entityId: entity,
      tad_onboarding_reservation: correlation,
    });
    const result = await service().exchangeOAuth({
      access_token: access,
      intended_role: OAuthPortalRole.ADVERTISER,
    });
    expect(result.user.entityId).toBe(entity);
    expect(result.access_token).toBe(access);
    expect(prisma.idempotencyKey.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { key: correlation } }),
    );
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("does not exchange a correlated advertiser identity into an admin session", async () => {
    correlatedIdentity();
    await expect(
      service().exchangeOAuth({
        ...dto,
        intended_role: OAuthPortalRole.ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("denies admin portal access to a Prisma user without ADMIN role", async () => {
    getUser.mockResolvedValue({
      data: {
        user: { id: subject, email: "staff@example.com", app_metadata: {} },
      },
      error: null,
    });
    prisma.user.findUnique.mockResolvedValue({
      id: "staff-1",
      email: "staff@example.com",
      role: "ADVERTISER",
    });
    await expect(
      service().exchangeOAuth({
        access_token: "staff-token",
        intended_role: OAuthPortalRole.ADMIN,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(updateUserById).not.toHaveBeenCalled();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it("allows a verified ADMIN account to receive ADMIN claims", async () => {
    prisma.advertiser.findUnique.mockResolvedValue(null);
    getUser.mockResolvedValue({
      data: {
        user: {
          id: adminSubject,
          email: "admin@example.com",
          is_anonymous: false,
          app_metadata: { role: "ADMIN", entityId: null },
        },
      },
      error: null,
    });
    prisma.user.findUnique.mockResolvedValue({
      id: "admin-1",
      email: "admin@example.com",
      role: "ADMIN",
    });
    const access = signed({ role: "ADMIN", entityId: null }, adminSubject);
    const result = await service().exchangeOAuth({
      access_token: access,
      intended_role: OAuthPortalRole.ADMIN,
    });
    expect(result.access_token).toBe(access);
    expect(updateUserById).not.toHaveBeenCalled();
  });
});
