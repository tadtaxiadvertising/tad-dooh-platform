import * as jwt from "jsonwebtoken";
import {
  canonicalDriverPhone,
  verifyDriverPhoneSession,
} from "./driver-phone-session.candidate";

describe("AUTH-002 verified linked-driver phone session candidate", () => {
  const authId = "10000000-0000-4000-8000-000000000001";
  const driverId = "10000000-0000-4000-8000-000000000002";
  const phone = "+18095550100";

  function fixture() {
    const metadata = {
      role: "DRIVER",
      entityId: driverId,
      tad_driver_activation: "b".repeat(64),
    };
    const user = {
      id: authId,
      phone: "18095550100",
      phone_confirmed_at: "2026-01-01T00:00:00.000Z",
      is_anonymous: false,
      app_metadata: metadata,
    };
    const accessToken = jwt.sign(
      {
        sub: authId,
        role: "authenticated",
        aud: "authenticated",
        session_id: "10000000-0000-4000-8000-000000000003",
        app_metadata: metadata,
      },
      "fixture-signing-key-not-production",
      { expiresIn: "5m" },
    );
    const signInWithPassword = jest.fn().mockResolvedValue({
      data: {
        user,
        session: {
          access_token: accessToken,
          refresh_token: "synthetic-refresh-token",
        },
      },
      error: null,
    });
    const getUser = jest.fn().mockResolvedValue({
      data: { user },
      error: null,
    });
    const provider = {
      createIsolatedAnonClient: jest.fn(() => ({
        auth: { signInWithPassword, getUser },
      })),
    };
    const driver = {
      id: driverId,
      authUserId: authId,
      phone: "809-555-0100",
      status: "PENDIENTE_PAGO",
    };
    const findUnique = jest.fn().mockResolvedValue(driver);
    const receipt = {
      driverId: "public-driver-onboarding:single-use:v1",
      path: "/onboarding/driver",
      method: "POST",
      isLocked: false,
      response: JSON.stringify({
        state: "SESSION_READY",
        authUserId: authId,
        driverId,
      }),
    };
    const findReceipt = jest.fn().mockResolvedValue(receipt);
    const prisma = {
      driver: { findUnique },
      idempotencyKey: { findUnique: findReceipt },
    };
    const run = (
      input: unknown = phone,
      password: unknown = "fixture-password",
    ) =>
      verifyDriverPhoneSession(provider as never, prisma as never, input, password);
      verifyDriverPhoneSession(
        provider as never,
        prisma as never,
        input,
        password,
      );
    return {
      user,
      driver,
      accessToken,
      signInWithPassword,
      getUser,
      provider,
      findUnique,
      findReceipt,
      run,
    };
  }

  it.each(["8095550100", "1 809 555 0100", "+1 (809) 555-0100"])(
    "normalizes supported syntax without asserting ownership: %s",
    (value) => expect(canonicalDriverPhone(value)).toBe(phone),
  );

  it.each([
    "",
    "8095550100 ext 5",
    "2125550100",
    "+442079460000",
    "abc8095550100",
    null,
  ])("rejects unsupported syntax: %p", async (value) => {
    const f = fixture();
    expect(canonicalDriverPhone(value)).toBeNull();
    expect(await f.run(value)).toEqual({ kind: "denied" });
    expect(f.provider.createIsolatedAnonClient).not.toHaveBeenCalled();
  });

  it("returns only a fresh verified session with an exact existing link", async () => {
    const f = fixture();
    expect(await f.run("809-555-0100")).toEqual({
      kind: "verified-session",
      authUserId: authId,
      driverId,
      accessToken: f.accessToken,
      refreshToken: "synthetic-refresh-token",
    });
    expect(f.signInWithPassword).toHaveBeenCalledWith({
      phone,
      password: "fixture-password",
    });
    expect(f.getUser).toHaveBeenCalledWith(f.accessToken);
    expect(f.findUnique).toHaveBeenCalledWith({
      where: { authUserId: authId },
      select: { id: true, authUserId: true, phone: true, status: true },
    });
  });

  it.each([
    { phone_confirmed_at: null },
    { phone_confirmed_at: "invalid" },
    { phone: "18295550100" },
    { is_anonymous: true },
    { id: "another-auth-user" },
    { app_metadata: { role: "ADMIN", entityId: driverId } },
    { app_metadata: { role: "DRIVER", entityId: "another-driver" } },
    {
      app_metadata: {
        role: "DRIVER",
        entityId: driverId,
        tad_onboarding_reservation: "advertiser-receipt",
      },
    },
  ])("denies changed or unverified provider identity: %p", async (change) => {
    const f = fixture();
    f.getUser.mockResolvedValue({
      data: { user: { ...f.user, ...change } },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { authUserId: null },
    { authUserId: "another-auth-user" },
    { id: "another-driver" },
    { phone: "8295550100" },
    { status: "BLOQUEADO" },
  ])("denies missing or inconsistent durable driver link: %p", async (change) => {
    const f = fixture();
    f.findUnique.mockResolvedValue(
      change === null ? null : { ...f.driver, ...change },
    );
    expect(await f.run()).toEqual({ kind: "denied" });
  });
  ])(
    "denies missing or inconsistent durable driver link: %p",
    async (change) => {
      const f = fixture();
      f.findUnique.mockResolvedValue(
        change === null ? null : { ...f.driver, ...change },
      );
      expect(await f.run()).toEqual({ kind: "denied" });
    },
  );

  it("fails closed without fallback when credentials or provider verification fail", async () => {
    const f = fixture();
    f.signInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: "fixture invalid credentials" },
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.getUser).not.toHaveBeenCalled();
    f.getUser.mockRejectedValueOnce(new Error("fixture provider unavailable"));
    expect(await f.run()).toEqual({ kind: "unavailable" });
    expect(f.findUnique).not.toHaveBeenCalled();
    f.findUnique.mockRejectedValueOnce(new Error("fixture database unavailable"));
    f.findUnique.mockRejectedValueOnce(
      new Error("fixture database unavailable"),
    );
    expect(await f.run()).toEqual({ kind: "unavailable" });
  });

  it("denies staged DRIVER claims while provider registration marker remains", async () => {
    const f = fixture();
    f.getUser.mockResolvedValue({
      data: {
        user: {
          ...f.user,
          app_metadata: {
            ...f.user.app_metadata,
            tad_driver_registration: "a".repeat(64),
          },
        },
      },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.findUnique).not.toHaveBeenCalled();
  });

  it("denies stale pending marker in token even after provider removes it", async () => {
    const f = fixture();
    const access_token = jwt.sign(
      {
        sub: authId,
        role: "authenticated",
        aud: "authenticated",
        session_id: "10000000-0000-4000-8000-000000000003",
        app_metadata: {
          role: "DRIVER",
          entityId: driverId,
          tad_driver_registration: "a".repeat(64),
        },
      },
      "fixture-signing-key-not-production",
      { expiresIn: "5m" },
    );
    f.signInWithPassword.mockResolvedValue({
      data: {
        user: f.user,
        session: { access_token, refresh_token: "synthetic-refresh-token" },
      },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.findUnique).not.toHaveBeenCalled();
  });

  it("denies phone login if neither pending nor activation marker exists", async () => {
    const f = fixture();
    const app_metadata = { role: "DRIVER", entityId: driverId };
    const user = { ...f.user, app_metadata };
    const access_token = jwt.sign(
      {
        sub: authId,
        role: "authenticated",
        aud: "authenticated",
        session_id: "10000000-0000-4000-8000-000000000003",
        app_metadata,
      },
      "fixture-signing-key-not-production",
      { expiresIn: "5m" },
    );
    f.signInWithPassword.mockResolvedValue({
      data: {
        user,
        session: { access_token, refresh_token: "synthetic-refresh-token" },
      },
      error: null,
    });
    f.getUser.mockResolvedValue({ data: { user }, error: null });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.findUnique).not.toHaveBeenCalled();
    expect(f.findReceipt).not.toHaveBeenCalled();
  });

  it("does not issue a phone session without a committed activation receipt", async () => {
    const f = fixture();
    f.findReceipt.mockResolvedValue(null);
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.findReceipt).toHaveBeenCalledTimes(1);
  });

  it("rejects a token that is not a Supabase user-session shape", async () => {
    const f = fixture();
    f.signInWithPassword.mockResolvedValue({
      data: {
        user: f.user,
        session: {
          access_token: jwt.sign(
            { sub: authId, role: "DRIVER", type: "pairing" },
            "fixture-other-key",
          ),
          refresh_token: "synthetic-refresh-token",
        },
      },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.getUser).not.toHaveBeenCalled();
  });
});
