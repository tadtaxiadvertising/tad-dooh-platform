import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("Request-scoped Auth clients", () => {
  const oauthSubject = "10000000-0000-4000-8000-000000000031";
  const oauthEntity = "10000000-0000-4000-8000-000000000032";
  const sessionId = "10000000-0000-4000-8000-000000000033";
  const oauthMeta = { role: "ADVERTISER", entityId: oauthEntity };
  const oauthUser = {
    id: oauthSubject,
    email: "oauth@example.invalid",
    is_anonymous: false,
    app_metadata: oauthMeta,
  };
  function signed(jti: string) {
    return jwt.sign(
      {
        sub: oauthSubject,
        session_id: sessionId,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: oauthMeta,
        jti,
      },
      "synthetic-isolation-only",
      { expiresIn: "5m" },
    );
  }
  function passwordUser(label: string, authorized: boolean) {
    const n = label === "first" ? "1" : "2";
    return {
      id: "20000000-0000-4000-8000-00000000000" + n,
      email: label + "@example.invalid",
      is_anonymous: false,
      app_metadata: authorized
        ? {
            role: "ADVERTISER",
            entityId: "30000000-0000-4000-8000-00000000000" + n,
          }
        : {},
    };
  }
  function passwordToken(label: string, authorized: boolean) {
    const user = passwordUser(label, authorized);
    return jwt.sign(
      {
        sub: user.id,
        session_id: user.id,
        role: "authenticated",
        aud: "authenticated",
        app_metadata: user.app_metadata,
      },
      "synthetic-isolation-only",
      { expiresIn: "5m" },
    );
  }
  function fixture() {
    const arrivals: Array<() => void> = [];
    const clients: Array<{
      signInWithPassword: jest.Mock;
      getUser: jest.Mock;
      refreshSession: jest.Mock;
    }> = [];
    function createClient() {
      let subject: string | undefined;
      const auth = {
        signInWithPassword: jest.fn(async ({ email }: { email: string }) => {
          subject = email.split("@")[0];
          // Force two sign-ins to overlap before either can refresh.
          await new Promise<void>((resolve) => {
            arrivals.push(resolve);
            if (arrivals.length === 2) arrivals.forEach((done) => done());
          });
          const label = email.split("@")[0];
          const user = passwordUser(label, false);
          return {
            data: {
              user,
              session: {
                user,
                access_token: passwordToken(label, false),
                refresh_token: "refresh-" + label,
              },
            },
            error: null,
          };
        }),
        getUser: jest.fn(async (_token: string) => ({
          data: { user: passwordUser(subject!, true) },
          error: null,
        })),
        refreshSession: jest.fn(async () => {
          const label = subject!;
          const user = passwordUser(label, true);
          return {
            data: {
              user,
              session: {
                user,
                access_token: passwordToken(label, true),
                refresh_token: "new-refresh-" + label,
              },
            },
            error: null,
          };
        }),
      };
      clients.push(auth);
      return { auth };
    }

    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const shared = createClient();
    const getAnonClient = jest.fn(() => shared);
    const createIsolatedAnonClient = jest.fn(createClient);
    const getClient = jest.fn(() => ({
      auth: { admin: { updateUserById } },
    }));
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      supabaseService: { getAnonClient, createIsolatedAnonClient, getClient },
      prisma: {
        user: { findUnique: jest.fn().mockResolvedValue(null) },
        driver: { findUnique: jest.fn().mockResolvedValue(null) },
        advertiser: {
          findUnique: jest.fn(
            async ({ where }: { where: { email: string } }) => ({
              id:
                where.email === oauthUser.email
                  ? oauthEntity
                  : passwordUser(where.email.split("@")[0], true).app_metadata
                      .entityId,
              status: "ACTIVE",
            }),
          ),
        },
      },
      logger: {
        log: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    });
    return {
      service,
      clients,
      getAnonClient,
      createIsolatedAnonClient,
      updateUserById,
      getClient,
    };
  }

  it("does not share mutable session state across concurrent password logins", async () => {
    const f = fixture();
    const results = await Promise.all(
      ["first", "second"].map((subject) =>
        f.service.login({
          email: subject + "@example.invalid",
          password: "synthetic-password",
        }),
      ),
    );
    expect(results.map((result) => jwt.decode(result.access_token))).toEqual([
      expect.objectContaining({ sub: passwordUser("first", true).id }),
      expect.objectContaining({ sub: passwordUser("second", true).id }),
    ]);
    expect(results.map((result) => result.refresh_token)).toEqual([
      "new-refresh-first",
      "new-refresh-second",
    ]);
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(2);
    expect(f.getAnonClient).not.toHaveBeenCalled();
    expect(f.clients[1].refreshSession).toHaveBeenCalledWith({
      refresh_token: "refresh-first",
    });
    expect(f.clients[2].refreshSession).toHaveBeenCalledWith({
      refresh_token: "refresh-second",
    });
  });

  it("uses one isolated client for the entire OAuth exchange", async () => {
    const f = fixture();
    const original = signed("original");
    const next = signed("renewed");
    const isolated = {
      signInWithPassword: jest.fn(),
      getUser: jest
        .fn()
        .mockResolvedValue({ data: { user: oauthUser }, error: null }),
      refreshSession: jest.fn().mockResolvedValue({
        data: {
          user: oauthUser,
          session: {
            user: oauthUser,
            access_token: next,
            refresh_token: "renewed-oauth",
          },
        },
        error: null,
      }),
    };
    f.createIsolatedAnonClient.mockReturnValueOnce({ auth: isolated });
    const result = await f.service.exchangeOAuth({
      access_token: original,
      refresh_token: "refresh-oauth",
      intended_role: OAuthPortalRole.ADVERTISER,
    });
    expect(result.access_token).toBe(next);
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(1);
    expect(f.getAnonClient).not.toHaveBeenCalled();
    expect(isolated.getUser).toHaveBeenCalledWith(original);
    expect(isolated.getUser).toHaveBeenLastCalledWith(next);
    expect(isolated.refreshSession).toHaveBeenCalledWith({
      refresh_token: "refresh-oauth",
    });
  });

  it("rejects OAuth when isolated Auth is unavailable without shared fallback", async () => {
    const f = fixture();
    f.createIsolatedAnonClient.mockReturnValueOnce(undefined as never);
    await expect(
      f.service.exchangeOAuth({
        access_token: "old-oauth",
        intended_role: OAuthPortalRole.ADVERTISER,
      }),
    ).rejects.toMatchObject({ status: 401 });
    expect(f.getAnonClient).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
    expect(f.getClient).not.toHaveBeenCalled();
  });
});
