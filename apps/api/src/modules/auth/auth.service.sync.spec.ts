import { AuthService } from "./auth.service";

describe("AuthService bootstrap sync", () => {
  const prisma = {
    user: { findMany: jest.fn() },
    advertiser: { findMany: jest.fn() },
    driver: { findMany: jest.fn() },
  };
  const listUsers = jest.fn();
  const getUserById = jest.fn();
  const updateUserById = jest.fn();
  const createUser = jest.fn();
  const supabase = {
    getClient: jest.fn(() => ({
      auth: { admin: { listUsers, getUserById, updateUserById, createUser } },
    })),
  };
  const originalSecret = process.env.BOOTSTRAP_SECRET;
  const previousEnabled = process.env.BOOTSTRAP_MAINTENANCE_ENABLED;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BOOTSTRAP_SECRET = "test-secret";
    process.env.BOOTSTRAP_MAINTENANCE_ENABLED = "true";
    prisma.user.findMany.mockResolvedValue([]);
    prisma.advertiser.findMany.mockResolvedValue([
      { id: "adv-1", email: "advertiser@example.com" },
    ]);
    prisma.driver.findMany.mockResolvedValue([]);
    updateUserById.mockResolvedValue({ error: null });
    getUserById.mockResolvedValue({
      data: { user: { id: "auth-1", email: "advertiser@example.com" } },
      error: null,
    });
  });

  afterAll(() => {
    if (previousEnabled === undefined)
      delete process.env.BOOTSTRAP_MAINTENANCE_ENABLED;
    else process.env.BOOTSTRAP_MAINTENANCE_ENABLED = previousEnabled;
    if (originalSecret === undefined) delete process.env.BOOTSTRAP_SECRET;
    else process.env.BOOTSTRAP_SECRET = originalSecret;
  });

  const service = () => {
    const instance = Object.create(AuthService.prototype) as AuthService;
    Object.assign(instance, {
      prisma,
      supabaseService: supabase,
      logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });
    return instance;
  };

  it("never creates a new identity with a shared password", async () => {
    listUsers.mockResolvedValue({ data: { users: [] }, error: null });
    const result = await service().syncUsersToSupabaseAuth("test-secret");
    expect(result.synced).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(createUser).not.toHaveBeenCalled();
  });

  it("updates an existing identity after one paginated listing", async () => {
    listUsers.mockResolvedValue({
      data: { users: [{ id: "auth-1", email: "advertiser@example.com" }] },
      error: null,
    });
    const result = await service().syncUsersToSupabaseAuth("test-secret");
    expect(result).toEqual({ synced: 1, errors: [] });
    expect(listUsers).toHaveBeenCalledTimes(1);
    expect(updateUserById).toHaveBeenCalledWith("auth-1", {
      app_metadata: { role: "ADVERTISER", entityId: "adv-1" },
    });
  });

  it.each([
    { tad_driver_registration: "a".repeat(64) },
    { tad_driver_activation: "a".repeat(64) },
    { tad_onboarding_reservation: "a".repeat(64) },
    { role: "ADMIN", entityId: "other-entity" },
    { role: "ADVERTISER", entityId: "other-entity" },
  ])(
    "does not overwrite protected or incompatible metadata: %p",
    async (app_metadata) => {
      listUsers.mockResolvedValue({
        data: {
          users: [
            { id: "auth-1", email: "advertiser@example.com", app_metadata },
          ],
        },
        error: null,
      });
      const result = await service().syncUsersToSupabaseAuth("test-secret");
      expect(result.synced).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(updateUserById).not.toHaveBeenCalled();
      expect(createUser).not.toHaveBeenCalled();
    },
  );

  it("denies stale listing when the fresh identity becomes correlated", async () => {
    listUsers.mockResolvedValue({
      data: { users: [{ id: "auth-1", email: "advertiser@example.com" }] },
      error: null,
    });
    getUserById.mockResolvedValue({
      data: {
        user: {
          id: "auth-1",
          email: "advertiser@example.com",
          app_metadata: { tad_driver_registration: "a".repeat(64) },
        },
      },
      error: null,
    });
    const result = await service().syncUsersToSupabaseAuth("test-secret");
    expect(result.synced).toBe(0);
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("fails closed if current provider identity cannot be checked", async () => {
    listUsers.mockResolvedValue({
      data: { users: [{ id: "auth-1", email: "advertiser@example.com" }] },
      error: null,
    });
    getUserById.mockResolvedValue({
      data: { user: null },
      error: new Error("fixture unavailable"),
    });
    const result = await service().syncUsersToSupabaseAuth("test-secret");
    expect(result.synced).toBe(0);
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("rejects an invalid secret before listing identities", async () => {
    await expect(
      service().syncUsersToSupabaseAuth("invalid"),
    ).rejects.toMatchObject({
      status: 403,
    });
    expect(listUsers).not.toHaveBeenCalled();
  });
  it.each([undefined, "false", "TRUE"])(
    "rejects sync when maintenance flag is %s before DB or Auth access",
    async (enabled) => {
      if (enabled === undefined)
        delete process.env.BOOTSTRAP_MAINTENANCE_ENABLED;
      else process.env.BOOTSTRAP_MAINTENANCE_ENABLED = enabled;
      await expect(
        service().syncUsersToSupabaseAuth("test-secret"),
      ).rejects.toMatchObject({ status: 403 });
      expect(prisma.user.findMany).not.toHaveBeenCalled();
      expect(prisma.advertiser.findMany).not.toHaveBeenCalled();
      expect(supabase.getClient).not.toHaveBeenCalled();
    },
  );
});
