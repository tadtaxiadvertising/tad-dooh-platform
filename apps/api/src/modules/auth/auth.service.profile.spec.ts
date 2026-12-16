import { AuthService } from "./auth.service";

describe("AuthService profile credential redaction", () => {
  const prisma = {
    user: { findFirst: jest.fn(), update: jest.fn() },
    advertiser: { findFirst: jest.fn(), update: jest.fn() },
    driver: { findFirst: jest.fn(), update: jest.fn() },
  };
  const service = Object.create(AuthService.prototype) as AuthService;

  beforeEach(() => {
    jest.resetAllMocks();
    Object.assign(service, {
      prisma,
      supabaseService: { getClient: jest.fn(() => ({})) },
    });
    prisma.user.findFirst.mockResolvedValue(null);
    prisma.advertiser.findFirst.mockResolvedValue(null);
    prisma.driver.findFirst.mockResolvedValue(null);
  });

  it.each([
    ["user", "ADMIN"],
    ["advertiser", "ADVERTISER"],
    ["driver", "DRIVER"],
  ] as const)("omits credentials from a %s profile", async (model, role) => {
    const record = {
      id: "identity-1",
      role,
      email: "profile@example.test",
      password: "synthetic-credential-fixture",
    };
    prisma[model].findFirst.mockResolvedValue(record);

    const result = await service.getProfile(record.id);

    expect(result).toEqual({
      id: record.id,
      role,
      email: record.email,
    });
    expect(result).not.toHaveProperty("password");
    expect(record.password).toBe("synthetic-credential-fixture");
  });

  it("omits a null legacy password field too", async () => {
    prisma.driver.findFirst.mockResolvedValue({
      id: "identity-1",
      password: null,
      fullName: "Driver",
    });

    expect(await service.getProfile("identity-1")).toEqual({
      id: "identity-1",
      fullName: "Driver",
      role: "DRIVER",
    });
  });

  it("preserves the guest response", async () => {
    expect(await service.getProfile("identity-1")).toEqual({
      id: "identity-1",
      role: "GUEST",
    });
  });

  it("redacts credentials from a name-only profile update response", async () => {
    prisma.user.findFirst.mockResolvedValue({
      id: "identity-1",
      role: "ADMIN",
      name: "Updated name",
      password: "synthetic-credential-fixture",
    });

    const result = await service.updateProfile("identity-1", {
      name: "Updated name",
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "identity-1" },
      data: { name: "Updated name" },
    });
    expect(result).toEqual({
      id: "identity-1",
      role: "ADMIN",
      name: "Updated name",
    });
  });
});
