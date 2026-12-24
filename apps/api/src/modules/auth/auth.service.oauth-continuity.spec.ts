import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("OAuth issued-session continuity", () => {
  const subject = "10000000-0000-4000-8000-000000000001";
  const entity = "10000000-0000-4000-8000-000000000002";
  const sessionId = "10000000-0000-4000-8000-000000000003";
  const other = "10000000-0000-4000-8000-000000000004";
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
      "synthetic-oauth-session-fixture",
      { expiresIn: "5m" },
    );
  }

  function fixture() {
    const original = sign();
    const next = sign({ jti: "renewed" });
    const response = {
      data: {
        user,
        session: {
          user,
          access_token: next,
          refresh_token: "renewed-fixture",
        },
      },
      error: null,
    };
    const getUser = jest
      .fn()
      .mockResolvedValue({ data: { user }, error: null });
    const refreshSession = jest.fn().mockResolvedValue(response);
    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const createIsolatedAnonClient = jest.fn(() => ({
      auth: { getUser, refreshSession },
    }));
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      supabaseService: {
        createIsolatedAnonClient,
        getClient: () => ({ auth: { admin: { updateUserById } } }),
      },
      prisma: {
        user: { findUnique: jest.fn().mockResolvedValue(null) },
        driver: { findUnique: jest.fn().mockResolvedValue(null) },
        advertiser: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: entity, status: "ACTIVE" }),
        },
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
      response,
      refreshSession,
      getUser,
      updateUserById,
      createIsolatedAnonClient,
      run: (access_token = original, refresh_token?: string) =>
        service.exchangeOAuth({
          access_token,
          refresh_token,
          intended_role: OAuthPortalRole.ADVERTISER,
        }),
    };
  }

  it("returns an unchanged verified access token without an unverified refresh token", async () => {
    const f = fixture();
    const result = await f.run();
    expect(result.access_token).toBe(f.original);
    expect(result.refresh_token).toBe("");
    expect(f.refreshSession).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
  });

  it.each([
    { sub: other },
    { session_id: undefined },
    { aud: "other" },
    { app_metadata: { role: "ADMIN", entityId: entity } },
    { app_metadata: { role: "ADVERTISER", entityId: other } },
  ])("rejects incompatible unchanged access token: %p", async (change) => {
    const f = fixture();
    await expect(f.run(sign(change))).rejects.toMatchObject({ status: 403 });
    expect(f.refreshSession).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
  });

  it("does not echo an unchecked caller refresh token even with unchanged claims", async () => {
    const f = fixture();
    const result = await f.run(f.original, "caller-fixture");
    expect(result.access_token).toBe(f.next);
    expect(result.refresh_token).toBe("renewed-fixture");
    expect(f.refreshSession).toHaveBeenCalledTimes(1);
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(1);
    expect(f.getUser).toHaveBeenLastCalledWith(f.next);
    expect(f.updateUserById).not.toHaveBeenCalled();
  });

  it.each([
    { sub: other },
    { session_id: other },
    { app_metadata: { role: "ADMIN", entityId: entity } },
  ])(
    "rejects credentials rotated for a different authorization: %p",
    async (change) => {
      const f = fixture();
      f.response.data.session.access_token = sign(change);
      await expect(f.run(f.original, "caller-fixture")).rejects.toMatchObject({
        status: 403,
      });
      expect(f.refreshSession).toHaveBeenCalledTimes(1);
      expect(f.updateUserById).not.toHaveBeenCalled();
    },
  );
});
