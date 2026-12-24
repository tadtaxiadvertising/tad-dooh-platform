import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("Request-scoped Auth clients", () => {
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
          return {
            data: {
              user: { id: subject, email, app_metadata: {} },
              session: {
                access_token: "old-" + subject,
                refresh_token: "refresh-" + subject,
              },
            },
            error: null,
          };
        }),
        getUser: jest.fn(async (token: string) => {
          subject = token.slice("old-".length);
          return {
            data: {
              user: {
                id: subject,
                email: subject + "@example.invalid",
                app_metadata: {},
              },
            },
            error: null,
          };
        }),
        refreshSession: jest.fn(async () => ({
          data: {
            session: {
              access_token: "new-" + subject,
              refresh_token: "new-refresh-" + subject,
            },
          },
          error: null,
        })),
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
              id: "entity-" + where.email.split("@")[0],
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
    expect(results.map((result) => result.access_token)).toEqual([
      "new-first",
      "new-second",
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
    const result = await f.service.exchangeOAuth({
      access_token: "old-oauth",
      refresh_token: "refresh-oauth",
      intended_role: OAuthPortalRole.ADVERTISER,
    });
    expect(result.access_token).toBe("new-oauth");
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(1);
    expect(f.getAnonClient).not.toHaveBeenCalled();
    expect(f.clients[1].getUser).toHaveBeenCalledWith("old-oauth");
    expect(f.clients[1].refreshSession).toHaveBeenCalledWith({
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
