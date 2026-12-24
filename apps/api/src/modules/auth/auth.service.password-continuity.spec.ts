import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";

describe("Password login session continuity", () => {
  const subject = "10000000-0000-4000-8000-000000000041";
  const entity = "10000000-0000-4000-8000-000000000042";
  const sessionId = "10000000-0000-4000-8000-000000000043";
  const other = "10000000-0000-4000-8000-000000000044";
  const metadata = { role: "ADVERTISER", entityId: entity };
  const user = {
    id: subject,
    email: "fixture@example.invalid",
    is_anonymous: false,
    app_metadata: metadata,
  };

  function sign(change: Record<string, unknown> = {}) {
    return jwt.sign(
      {
        sub: subject,
        session_id: sessionId,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: metadata,
        ...change,
      },
      "synthetic-password-continuity-only",
      { expiresIn: "5m" },
    );
  }

  function fixture() {
    const original = sign({ app_metadata: {} });
    const next = sign();
    const originalUser = { ...user, app_metadata: {} };
    const initial = {
      data: {
        user: originalUser,
        session: {
          user: originalUser,
          access_token: original,
          refresh_token: "fixture-original-refresh",
        },
      },
      error: null,
    };
    const refreshed = {
      data: {
        user,
        session: {
          user,
          access_token: next,
          refresh_token: "fixture-renewed-refresh",
        },
      },
      error: null,
    };
    const signInWithPassword = jest.fn().mockResolvedValue(initial);
    const refreshSession = jest.fn().mockResolvedValue(refreshed);
    const getUser = jest
      .fn()
      .mockResolvedValue({ data: { user }, error: null });
    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const createIsolatedAnonClient = jest.fn(() => ({
      auth: { signInWithPassword, getUser, refreshSession },
    }));
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      driver: { findUnique: jest.fn().mockResolvedValue(null) },
      advertiser: { findUnique: jest.fn().mockResolvedValue({ id: entity }) },
    };
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      prisma,
      supabaseService: {
        createIsolatedAnonClient,
        getClient: () => ({ auth: { admin: { updateUserById } } }),
      },
      logger: {
        log: jest.fn(),
        warn: jest.fn(),
        debug: jest.fn(),
        error: jest.fn(),
      },
    });
    return {
      original,
      next,
      initial,
      refreshed,
      prisma,
      getUser,
      refreshSession,
      updateUserById,
      createIsolatedAnonClient,
      run: () =>
        service.login({ email: user.email, password: "synthetic-password" }),
    };
  }

  it("issues only independently verified credentials on the original isolated client", async () => {
    const f = fixture();
    const result = await f.run();
    expect(result.access_token).toBe(f.next);
    expect(result.refresh_token).toBe("fixture-renewed-refresh");
    expect(f.getUser).toHaveBeenCalledWith(f.original);
    expect(f.getUser).toHaveBeenLastCalledWith(f.next);
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(1);
    expect(f.refreshSession).toHaveBeenCalledTimes(1);
  });

  const changedClaims = [
    { sub: other },
    { session_id: other },
    { app_metadata: { role: "ADMIN", entityId: entity } },
    { app_metadata: { role: "ADVERTISER", entityId: other } },
  ];
  it.each(changedClaims)(
    "denies mismatched renewed claims: %p",
    async (change) => {
      const f = fixture();
      f.refreshed.data.session.access_token = sign(change);
      await expect(f.run()).rejects.toMatchObject({ status: 403 });
    },
  );

  it("denies a changed subject in the initial session before metadata mutation", async () => {
    const f = fixture();
    f.initial.data.session.access_token = sign({ sub: other });
    await expect(f.run()).rejects.toMatchObject({ status: 403 });
    expect(f.updateUserById).not.toHaveBeenCalled();
    expect(f.refreshSession).not.toHaveBeenCalled();
  });

  it("denies uncommitted driver before issuing metadata or credentials", async () => {
    const f = fixture();
    f.prisma.advertiser.findUnique.mockResolvedValue(null);
    f.prisma.driver.findUnique.mockResolvedValue({
      id: entity,
      authUserId: subject,
    });
    await expect(f.run()).rejects.toMatchObject({ status: 403 });
    expect(f.updateUserById).not.toHaveBeenCalled();
    expect(f.refreshSession).not.toHaveBeenCalled();
  });

  it("denies a mismatched fresh provider user after rotation", async () => {
    const f = fixture();
    f.getUser.mockResolvedValueOnce({ data: { user }, error: null });
    f.getUser.mockResolvedValueOnce({
      data: { user: { ...user, id: other } },
      error: null,
    });
    await expect(f.run()).rejects.toMatchObject({ status: 403 });
  });
});
