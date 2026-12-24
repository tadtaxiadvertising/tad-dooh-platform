import * as jwt from "jsonwebtoken";
import { renewVerifiedBusinessSession } from "./verified-session-renewal.candidate";

describe("Verified business-session renewal prerequisite", () => {
  const subject = "10000000-0000-4000-8000-000000000001";
  const other = "10000000-0000-4000-8000-000000000002";
  const entity = "10000000-0000-4000-8000-000000000003";
  const sessionId = "10000000-0000-4000-8000-000000000004";
  const alternateSession = "10000000-0000-4000-8000-000000000005";
  const correlation = "a".repeat(64);
  const key = "synthetic-renewal-fixture-only";
  type Expected = Parameters<typeof renewVerifiedBusinessSession>[3];

  function fixture(
    expected: Expected = {
      subject,
      role: "ADVERTISER",
      entityId: entity,
      advertiserCorrelation: correlation,
    },
  ) {
    const metadata = {
      role: expected.role,
      entityId: expected.entityId,
      tad_onboarding_reservation: expected.advertiserCorrelation,
      tad_driver_activation: expected.driverCorrelation,
    };
    const user = { id: subject, is_anonymous: false, app_metadata: metadata };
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
        key,
        { expiresIn: "5m" },
      );
    }
    // Original claims may predate a legitimately authorized role update.
    const original = sign({
      app_metadata: { ...metadata, role: "GUEST", entityId: null },
    });
    const next = sign();
    const getUser = jest
      .fn()
      .mockResolvedValue({ data: { user }, error: null });
    const response = {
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
    const refreshSession = jest.fn().mockResolvedValue(response);
    const createIsolatedAnonClient = jest.fn(() => ({
      auth: { getUser, refreshSession },
    }));
    const provider = { createIsolatedAnonClient };
    return {
      expected,
      metadata,
      user,
      sign,
      original,
      next,
      getUser,
      response,
      refreshSession,
      createIsolatedAnonClient,
      run: (access: unknown = original, refresh: unknown = "fixture-refresh") =>
        renewVerifiedBusinessSession(
          provider as never,
          access,
          refresh,
          expected,
        ),
    };
  }

  it("returns only independently verified renewed tokens", async () => {
    const f = fixture();
    expect(await f.run()).toEqual({
      kind: "verified",
      accessToken: f.next,
      refreshToken: "fixture-renewed-refresh",
    });
    expect(f.createIsolatedAnonClient).toHaveBeenCalledTimes(1);
    expect(f.getUser.mock.calls).toEqual([[f.original], [f.next]]);
    expect(f.refreshSession).toHaveBeenCalledWith({
      refresh_token: "fixture-refresh",
    });
  });

  it.each([
    { subject, role: "ADMIN", entityId: null } as const,
    {
      subject,
      role: "DRIVER",
      entityId: entity,
      driverCorrelation: correlation,
    } as const,
  ])(
    "preserves supported authorization representations: %p",
    async (expected) => {
      const f = fixture(expected);
      expect((await f.run()).kind).toBe("verified");
    },
  );

  it.each([
    { sub: other },
    { session_id: alternateSession },
    { role: "service_role" },
    { aud: "other" },
    { purpose: "pairing" },
  ])(
    "rejects renewed token with changed session claims: %p",
    async (change) => {
      const f = fixture();
      f.response.data.session.access_token = f.sign(change);
      expect(await f.run()).toEqual({ kind: "denied" });
    },
  );

  it.each([
    { role: "ADMIN" },
    { entityId: other },
    { tad_onboarding_reservation: undefined },
    { tad_driver_registration: correlation },
    { tad_driver_activation: correlation },
  ])("rejects renewed authorization metadata mismatch: %p", async (change) => {
    const f = fixture();
    f.response.data.session.access_token = f.sign({
      app_metadata: { ...f.metadata, ...change },
    });
    expect(await f.run()).toEqual({ kind: "denied" });
  });

  it("denies mismatched refresh response user or embedded session user", async () => {
    const f = fixture();
    f.response.data.user = { ...f.user, id: other };
    expect(await f.run()).toEqual({ kind: "denied" });
    f.response.data.user = f.user;
    f.response.data.session.user = { ...f.user, id: other };
    expect(await f.run()).toEqual({ kind: "denied" });
  });

  it("denies changed provider identity before rotation", async () => {
    const f = fixture();
    f.getUser.mockResolvedValueOnce({
      data: { user: { ...f.user, id: other } },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
    expect(f.refreshSession).not.toHaveBeenCalled();
  });

  it("denies changed provider role after rotation", async () => {
    const f = fixture();
    f.getUser.mockResolvedValueOnce({ data: { user: f.user }, error: null });
    f.getUser.mockResolvedValueOnce({
      data: { user: { ...f.user, app_metadata: { role: "ADMIN" } } },
      error: null,
    });
    expect(await f.run()).toEqual({ kind: "denied" });
  });

  it("denies unverified original token and missing refresh credentials", async () => {
    const f = fixture();
    expect(await f.run(f.sign({ sub: other }))).toEqual({ kind: "denied" });
    expect(await f.run(f.original, "")).toEqual({ kind: "denied" });
    expect(f.createIsolatedAnonClient).not.toHaveBeenCalled();
  });

  it("does not release credentials during a dependency outage", async () => {
    const f = fixture();
    f.refreshSession.mockRejectedValue(new Error("synthetic outage"));
    expect(await f.run()).toEqual({ kind: "unavailable" });
  });
});
