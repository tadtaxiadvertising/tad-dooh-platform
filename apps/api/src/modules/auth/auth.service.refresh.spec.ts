import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";

describe("AuthService login token refresh security", () => {
  const subject = "10000000-0000-4000-8000-000000000051";
  const entity = "10000000-0000-4000-8000-000000000052";
  const sessionId = "10000000-0000-4000-8000-000000000053";
  function signed(meta: Record<string, unknown>) {
    return jwt.sign(
      {
        sub: subject,
        session_id: sessionId,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: meta,
      },
      "synthetic-password-refresh-only",
      { expiresIn: "5m" },
    );
  }
  function initial(meta: Record<string, unknown>) {
    const user = {
      id: subject,
      email: "adv@example.com",
      is_anonymous: false,
      app_metadata: meta,
    };
    return {
      data: {
        user,
        session: {
          user,
          access_token: signed(meta),
          refresh_token: "old-refresh",
        },
      },
      error: null,
    };
  }
  function refreshed(meta: Record<string, unknown>) {
    const user = { ...initial(meta).data.user };
    return {
      data: {
        user,
        session: {
          user,
          access_token: signed(meta),
          refresh_token: "new-refresh",
        },
      },
      error: null,
    };
  }
  const prisma = {
    user: { findUnique: jest.fn() },
    advertiser: { findUnique: jest.fn() },
    driver: { findUnique: jest.fn(), findFirst: jest.fn() },
    idempotencyKey: { findUnique: jest.fn() },
  };
  const anonClient = {
    auth: {
      signInWithPassword: jest.fn(),
      getUser: jest.fn(),
      refreshSession: jest.fn(),
    },
  };
  const adminUpdate = jest.fn();
  const supabase = {
    createIsolatedAnonClient: jest.fn(() => anonClient),
    getClient: jest.fn(() => ({
      auth: { admin: { updateUserById: adminUpdate } },
    })),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.advertiser.findUnique.mockResolvedValue({ id: entity });
    prisma.driver.findUnique.mockResolvedValue(null);
    prisma.driver.findFirst.mockResolvedValue(null);
    anonClient.auth.signInWithPassword.mockResolvedValue(initial({}));
    anonClient.auth.getUser.mockResolvedValue({
      data: {
        user: initial({ role: "ADVERTISER", entityId: entity }).data.user,
      },
      error: null,
    });
    adminUpdate.mockResolvedValue({ error: null });
  });

  const service = () => {
    const instance = Object.create(AuthService.prototype) as AuthService;
    Object.assign(instance, {
      prisma,
      supabaseService: supabase,
      logger: {
        log: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
      },
    });
    return instance;
  };

  it("rejects login if refresh fails instead of returning stale claims", async () => {
    anonClient.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: new Error("refresh unavailable"),
    });
    await expect(
      service().login({ email: "adv@example.com", password: "password123" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(anonClient.auth.refreshSession).toHaveBeenCalledTimes(1);
  });

  it("returns only refreshed tokens after successful claims update", async () => {
    const response = refreshed({ role: "ADVERTISER", entityId: entity });
    anonClient.auth.refreshSession.mockResolvedValue(response);
    const result = await service().login({
      email: "adv@example.com",
      password: "password123",
    });
    expect(result.access_token).toBe(response.data.session.access_token);
    expect(result.refresh_token).toBe("new-refresh");
    expect(result.user.role).toBe("ADVERTISER");
  });

  const correlation = "b".repeat(64);

  function correlatedLogin() {
    anonClient.auth.signInWithPassword.mockResolvedValue(
      initial({ tad_onboarding_reservation: correlation }),
    );
  }

  const receipt = {
    driverId: "public-advertiser-onboarding:single-use:v1",
    path: "/onboarding/advertiser",
    method: "POST",
    isLocked: false,
    response: JSON.stringify({
      state: "COMMITTED",
      authUserId: subject,
      advertiserId: entity,
    }),
  };

  it.each([
    null,
    { ...receipt, isLocked: true },
    { ...receipt, response: "{}" },
  ])(
    "rejects unresolved correlated login before issuing claims (%p)",
    async (row) => {
      correlatedLogin();
      prisma.idempotencyKey.findUnique.mockResolvedValue(row);
      await expect(
        service().login({ email: "adv@example.com", password: "password123" }),
      ).rejects.toMatchObject({
        status: 403,
        response: {
          code: "ADVERTISER_REGISTRATION_RECONCILIATION_REQUIRED",
        },
      });
      expect(adminUpdate).not.toHaveBeenCalled();
      expect(anonClient.auth.refreshSession).not.toHaveBeenCalled();
    },
  );

  it("allows a correlated login only for its committed advertiser", async () => {
    correlatedLogin();
    prisma.idempotencyKey.findUnique.mockResolvedValue(receipt);
    const response = refreshed({
      role: "ADVERTISER",
      entityId: entity,
      tad_onboarding_reservation: correlation,
    });
    anonClient.auth.getUser.mockResolvedValue({
      data: { user: response.data.user },
      error: null,
    });
    anonClient.auth.refreshSession.mockResolvedValue(response);
    const result = await service().login({
      email: "adv@example.com",
      password: "password123",
    });
    expect(result.user.entityId).toBe(entity);
    expect(result.access_token).toBe(response.data.session.access_token);
  });

  it("rejects login when claims cannot be updated", async () => {
    adminUpdate.mockResolvedValue({ error: new Error("update denied") });
    await expect(
      service().login({ email: "adv@example.com", password: "password123" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(anonClient.auth.refreshSession).not.toHaveBeenCalled();
  });
});
