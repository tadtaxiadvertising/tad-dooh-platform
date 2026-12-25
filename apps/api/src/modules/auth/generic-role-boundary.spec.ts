import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("Generic session role containment", () => {
  const subject = "10000000-0000-4000-8000-000000000021";
  const sessionId = "10000000-0000-4000-8000-000000000022";
  const newEntity = "10000000-0000-4000-8000-000000000023";
  function signed(meta: Record<string, unknown>) {
    return jwt.sign(
      {
        sub: subject,
        session_id: sessionId,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: meta,
      },
      "synthetic-role-boundary-only",
      { expiresIn: "5m" },
    );
  }
  function fixture(
    metadata: Record<string, unknown>,
    records: {
      admin?: { id: string; role: string };
      advertiser?: { id: string };
      driver?: { id: string; authUserId: string };
    } = {},
  ) {
    const user = {
      id: subject,
      is_anonymous: false,
      email: "user@example.invalid",
      app_metadata: metadata,
    };
    const updateUserById = jest.fn(async (_id, { app_metadata }) => {
      user.app_metadata = app_metadata;
      return { error: null };
    });
    const refreshSession = jest.fn(async () => ({
      data: {
        user,
        session: {
          user,
          access_token: signed(user.app_metadata),
          refresh_token: "fixture-refresh",
        },
      },
      error: null,
    }));
    const client = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user }, error: null }),
        signInWithPassword: jest.fn().mockResolvedValue({
          data: {
            user,
            session: {
              access_token: "fixture-old",
              refresh_token: "fixture-refresh",
            },
          },
          error: null,
        }),
        refreshSession,
        admin: { updateUserById },
      },
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(records.admin ?? null) },
      advertiser: {
        findUnique: jest.fn().mockResolvedValue(records.advertiser ?? null),
        create: jest.fn().mockResolvedValue({
          id: newEntity,
          status: "PENDING_ONBOARDING",
        }),
      },
      driver: {
        findUnique: jest.fn().mockResolvedValue(records.driver ?? null),
      },
    };
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      prisma,
      supabaseService: {
        createIsolatedAnonClient: () => client,
        getClient: () => client,
      },
      logger: {
        log: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
      },
    });
    return {
      prisma,
      updateUserById,
      refreshSession,
      login: () =>
        service.login({ email: user.email, password: "fixture-password" }),
      oauth: (intended_role: OAuthPortalRole, includeRefresh = true) =>
        service.exchangeOAuth({
          access_token: signed(metadata),
          refresh_token: includeRefresh ? "fixture-refresh" : undefined,
          intended_role,
        }),
    };
  }
  const admin = { id: "10000000-0000-4000-8000-000000000024", role: "ADMIN" };
  const advertiser = { id: "advertiser-1" };
  const driver = { id: "driver-1", authUserId: subject };

  const loginCases = [
    [{ role: "ADVERTISER", entityId: advertiser.id }, { admin }],
    [{ role: "DRIVER", entityId: driver.id }, { admin }],
    [{ role: "ADVERTISER", entityId: "other-advertiser" }, { advertiser }],
    [{ role: "GUEST" }, { admin }],
    [{ role: "ADMIN", entityId: "other-admin" }, { admin }],
    [{}, { admin, driver }],
    [{}, { advertiser, driver }],
  ] as const;

  it.each(loginCases)(
    "denies incompatible email role inference: %p",
    async (metadata, records) => {
      const f = fixture(metadata, records);
      await expect(f.login()).rejects.toMatchObject({ status: 403 });
      expect(f.updateUserById).not.toHaveBeenCalled();
      expect(f.refreshSession).not.toHaveBeenCalled();
    },
  );

  const oauthCases = [
    [{ role: "ADMIN" }, {}, OAuthPortalRole.ADVERTISER],
    [{ role: "DRIVER", entityId: driver.id }, {}, OAuthPortalRole.ADVERTISER],
    [{}, { driver }, OAuthPortalRole.ADVERTISER],
    [{}, { admin }, OAuthPortalRole.ADVERTISER],
    [
      { role: "ADVERTISER", entityId: "other-advertiser" },
      { advertiser },
      OAuthPortalRole.ADVERTISER,
    ],
    [
      { role: "ADVERTISER", entityId: advertiser.id },
      {},
      OAuthPortalRole.ADVERTISER,
    ],
    [{ role: "GUEST" }, { admin }, OAuthPortalRole.ADMIN],
    [{ role: "ADMIN" }, { admin, driver }, OAuthPortalRole.ADMIN],
  ] as const;

  it.each(oauthCases)(
    "denies incompatible OAuth role inference: %p",
    async (metadata, records, role) => {
      const f = fixture(metadata, records);
      await expect(f.oauth(role)).rejects.toMatchObject({ status: 403 });
      expect(f.prisma.advertiser.create).not.toHaveBeenCalled();
      expect(f.updateUserById).not.toHaveBeenCalled();
      expect(f.refreshSession).not.toHaveBeenCalled();
    },
  );

  it("preserves explicit neutral advertiser enrollment", async () => {
    const f = fixture({ role: "GUEST" });
    const result = await f.oauth(OAuthPortalRole.ADVERTISER);
    expect(result.user.role).toBe("ADVERTISER");
    expect(result.needsOnboarding).toBe(true);
    expect(f.prisma.advertiser.create).toHaveBeenCalledTimes(1);
  });

  it("preserves an exact existing administrator binding instead of clearing it", async () => {
    const f = fixture({ role: "ADMIN", entityId: admin.id }, { admin });
    const result = await f.oauth(OAuthPortalRole.ADMIN, false);
    expect(result.user.entityId).toBe(admin.id);
    expect(f.updateUserById).not.toHaveBeenCalled();
  });
});
