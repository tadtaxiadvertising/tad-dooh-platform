import { createNeutralDriverProvisioningAdapter } from "./driver-neutral-supabase-adapter.candidate";

describe("AUTH-004 neutral Supabase provisioning adapter", () => {
  const input = {
    phone: "+18095550101",
    password: "synthetic-fixture-password",
    correlation: "a".repeat(64),
  };
  const authUserId = "10000000-0000-4000-8000-000000000001";

  function fixture() {
    const user = {
      id: authUserId,
      phone: input.phone.slice(1),
      is_anonymous: false,
      app_metadata: {
        role: "GUEST",
        tad_driver_registration: input.correlation,
      },
    };
    const createUser = jest.fn().mockResolvedValue({
      data: { user },
      error: null,
    });
    const listUsers = jest.fn();
    const updateUserById = jest.fn();
    const deleteUser = jest.fn();
    const getClient = jest.fn(() => ({
      auth: {
        admin: { createUser, listUsers, updateUserById, deleteUser },
      },
    }));
    const adapter = createNeutralDriverProvisioningAdapter({
      getClient,
    } as never);
    return {
      user,
      createUser,
      getClient,
      listUsers,
      updateUserById,
      deleteUser,
      adapter,
    };
  }

  it("creates only a neutral unconfirmed identity with exact correlation", async () => {
    const f = fixture();
    expect(await f.adapter.createNeutralIdentity(input)).toEqual({
      kind: "created",
      authUserId,
      correlation: input.correlation,
    });
    expect(f.createUser).toHaveBeenCalledTimes(1);
    expect(f.createUser).toHaveBeenCalledWith({
      phone: input.phone,
      password: input.password,
      phone_confirm: false,
      email_confirm: false,
      app_metadata: {
        role: "GUEST",
        tad_driver_registration: input.correlation,
      },
    });
    expect(f.listUsers).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
    expect(f.deleteUser).not.toHaveBeenCalled();
  });

  it.each([
    { phone: "8095550101" },
    { phone: "+442079460000" },
    { password: "short" },
    { password: "a".repeat(73) },
    { correlation: "invalid" },
  ])("rejects invalid inputs without reaching the SDK: %p", async (change) => {
    const f = fixture();
    expect(
      await f.adapter.createNeutralIdentity({ ...input, ...change }),
    ).toEqual({ kind: "unknown" });
    expect(f.getClient).not.toHaveBeenCalled();
  });

  it.each([
    { id: "invalid" },
    { phone: "18295550101" },
    { phone_confirmed_at: "2026-12-23T00:00:00Z" },
    { is_anonymous: true },
    { app_metadata: { role: "DRIVER" } },
    {
      app_metadata: { role: "GUEST", tad_driver_registration: "b".repeat(64) },
    },
    {
      app_metadata: {
        role: "GUEST",
        tad_driver_registration: input.correlation,
        entityId: authUserId,
      },
    },
    {
      app_metadata: {
        role: "GUEST",
        tad_driver_registration: input.correlation,
        tad_onboarding_reservation: "other",
      },
    },
  ])(
    "does not accept an inconsistent provider response: %p",
    async (change) => {
      const f = fixture();
      f.createUser.mockResolvedValue({
        data: { user: { ...f.user, ...change } },
        error: null,
      });
      expect(await f.adapter.createNeutralIdentity(input)).toEqual({
        kind: "unknown",
      });
      expect(f.createUser).toHaveBeenCalledTimes(1);
      expect(f.updateUserById).not.toHaveBeenCalled();
      expect(f.deleteUser).not.toHaveBeenCalled();
    },
  );

  it("does not reuse existing accounts or retry a duplicate response", async () => {
    const f = fixture();
    f.createUser.mockResolvedValue({
      data: { user: null },
      error: { code: "phone_exists" },
    });
    expect(await f.adapter.createNeutralIdentity(input)).toEqual({
      kind: "unknown",
    });
    expect(f.createUser).toHaveBeenCalledTimes(1);
    expect(f.listUsers).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
    expect(f.deleteUser).not.toHaveBeenCalled();
  });

  it("preserves unknown outcome after lost acknowledgement", async () => {
    const f = fixture();
    f.createUser.mockRejectedValue(new Error("synthetic transport failure"));
    expect(await f.adapter.createNeutralIdentity(input)).toEqual({
      kind: "unknown",
    });
    expect(f.createUser).toHaveBeenCalledTimes(1);
    expect(f.listUsers).not.toHaveBeenCalled();
    expect(f.deleteUser).not.toHaveBeenCalled();
  });
});
