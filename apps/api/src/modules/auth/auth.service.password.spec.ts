import { AuthService } from "./auth.service";

describe("AuthService password change reauthentication", () => {
  const user = { id: "auth-1", email: "fixture@example.test" };
  const input = {
    password: "new-fixture-password",
    currentPassword: "old-fixture-password",
  };
  const token = "fixture-bearer";
  const createIsolatedAnonClient = jest.fn();
  const getClient = jest.fn();
  const logger = { log: jest.fn(), warn: jest.fn() };
  const service = Object.create(AuthService.prototype) as AuthService;
  const getProfile = jest.fn();

  function fixture(identity = user) {
    return {
      auth: {
        getUser: jest
          .fn()
          .mockResolvedValue({ data: { user: identity }, error: null }),
        signInWithPassword: jest.fn().mockResolvedValue({
          data: { user: identity, session: { user: identity } },
          error: null,
        }),
        updateUser: jest
          .fn()
          .mockResolvedValue({ data: { user: identity }, error: null }),
        signOut: jest.fn().mockResolvedValue({ error: null }),
      },
    };
  }

  let client: ReturnType<typeof fixture>;

  beforeEach(() => {
    jest.resetAllMocks();
    client = fixture();
    createIsolatedAnonClient.mockReturnValue(client);
    getProfile.mockResolvedValue({ id: user.id, role: "ADMIN" });
    Object.assign(service, {
      supabaseService: { createIsolatedAnonClient, getClient },
      logger,
      getProfile,
    });
  });

  it("reauthenticates the bearer owner and updates through the user session", async () => {
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).resolves.toEqual({ id: user.id, role: "ADMIN" });

    expect(client.auth.getUser).toHaveBeenCalledWith(token);
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({
      email: user.email,
      password: input.currentPassword,
    });
    expect(client.auth.updateUser).toHaveBeenCalledWith({
      password: input.password,
    });
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(getClient).not.toHaveBeenCalled();
  });

  it.each([undefined, "", 123])(
    "rejects a missing or invalid current password (%s)",
    async (currentPassword) => {
      const payload = { ...input, currentPassword } as typeof input;
      const outcome = service.updateProfile(user.id, payload, token);
      await expect(outcome).rejects.toMatchObject({ status: 400 });
      expect(createIsolatedAnonClient).not.toHaveBeenCalled();
    },
  );

  it("rejects legacy or ambiguous sessions without provider proof", async () => {
    await expect(service.updateProfile(user.id, input)).rejects.toMatchObject({
      status: 403,
    });
    expect(createIsolatedAnonClient).not.toHaveBeenCalled();
  });

  it("rejects a bearer whose provider identity differs", async () => {
    client.auth.getUser.mockResolvedValue({
      data: { user: { ...user, id: "other" } },
      error: null,
    });
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 401 });
    expect(client.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(client.auth.updateUser).not.toHaveBeenCalled();
  });

  it("rejects incorrect credentials or an OAuth account without a password", async () => {
    client.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "fixture-provider-error" },
    });
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 401 });
    expect(client.auth.updateUser).not.toHaveBeenCalled();
    expect(logger.log).not.toHaveBeenCalled();
  });

  it("rejects mismatched reauthentication and closes the temporary session", async () => {
    const other = { ...user, id: "other" };
    client.auth.signInWithPassword.mockResolvedValue({
      data: { user: other, session: { user: other } },
      error: null,
    });
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 401 });
    expect(client.auth.updateUser).not.toHaveBeenCalled();
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("fails closed when the provider is unavailable without logging its error", async () => {
    client.auth.getUser.mockRejectedValue(new Error("fixture-sensitive-error"));
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 503 });
    expect(client.auth.updateUser).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "PROFILE_PASSWORD_VERIFICATION_UNAVAILABLE",
    );
  });

  it("fails closed if the public client is not configured", async () => {
    createIsolatedAnonClient.mockReturnValue(undefined);
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 503 });
    expect(getClient).not.toHaveBeenCalled();
  });

  it("does not report success if the provider rejects the update", async () => {
    client.auth.updateUser.mockResolvedValue({
      data: { user: null },
      error: { message: "fixture-provider-error" },
    });
    const outcome = service.updateProfile(user.id, input, token);
    await expect(outcome).rejects.toMatchObject({ status: 400 });
    expect(logger.log).not.toHaveBeenCalled();
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("uses independent sessions for concurrent requests", async () => {
    const other = { id: "auth-2", email: "other@example.test" };
    const otherClient = fixture(other);
    createIsolatedAnonClient
      .mockReturnValueOnce(client)
      .mockReturnValueOnce(otherClient);
    await Promise.all([
      service.updateProfile(user.id, input, token),
      service.updateProfile(
        other.id,
        { password: "other-new", currentPassword: "other-old" },
        "other-token",
      ),
    ]);
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({
      email: user.email,
      password: input.currentPassword,
    });
    expect(otherClient.auth.signInWithPassword).toHaveBeenCalledWith({
      email: other.email,
      password: "other-old",
    });
    expect(client.auth.updateUser).toHaveBeenCalledWith({
      password: input.password,
    });
    expect(otherClient.auth.updateUser).toHaveBeenCalledWith({
      password: "other-new",
    });
    expect(client.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(otherClient.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});
