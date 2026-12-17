import {
  FinancialOwnerIdentityAdapter,
  type CurrentOwnerAuthority,
  type FinancialIdentityPorts,
  type FinancialIdentityRequest,
  type FreshOwnerAuth,
  type OwnerRole,
} from "./financial-owner-identity.adapter";

const AUTH = "10000000-0000-4000-8000-000000000001";
const ENTITY = "10000000-0000-4000-8000-000000000002";
const SESSION = "10000000-0000-4000-8000-000000000003";
const OTHER = "10000000-0000-4000-8000-000000000004";
const CORRELATION = "a".repeat(64);
const BEARER = "Bearer fixture.header.signature";

function fixture(role: OwnerRole = "DRIVER") {
  const request: FinancialIdentityRequest = {
    headers: { authorization: BEARER },
    rawHeaders: ["Authorization", BEARER],
    user: { id: AUTH, role, entityId: ENTITY },
    supabaseSessionVerified: true,
  };
  const claims = {
    sub: AUTH,
    session_id: SESSION,
    role: "authenticated",
    aud: "authenticated",
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  const meta = {
    role,
    entityId: ENTITY,
    ...(role === "ADVERTISER"
      ? { tad_onboarding_reservation: CORRELATION }
      : {}),
  };
  const fresh: FreshOwnerAuth = {
    kind: "verified",
    user: { id: AUTH, is_anonymous: false, app_metadata: meta },
  };
  const authority: CurrentOwnerAuthority = {
    kind: "verified",
    link:
      role === "DRIVER"
        ? { kind: "driver-auth-link", authUserId: AUTH, entityId: ENTITY }
        : {
            kind: "advertiser-committed-link",
            authUserId: AUTH,
            entityId: ENTITY,
            correlation: CORRELATION,
          },
    session: { authUserId: AUTH, sessionId: SESSION, active: true },
    accessActive: true,
  };
  const decode = jest
    .fn<
      ReturnType<FinancialIdentityPorts["decode"]>,
      Parameters<FinancialIdentityPorts["decode"]>
    >()
    .mockReturnValue(claims);
  const getFreshUser = jest
    .fn<
      ReturnType<FinancialIdentityPorts["getFreshUser"]>,
      Parameters<FinancialIdentityPorts["getFreshUser"]>
    >()
    .mockResolvedValue(fresh);
  const resolveAuthority = jest
    .fn<
      ReturnType<FinancialIdentityPorts["resolveAuthority"]>,
      Parameters<FinancialIdentityPorts["resolveAuthority"]>
    >()
    .mockResolvedValue(authority);
  const adapter = new FinancialOwnerIdentityAdapter({
    decode,
    getFreshUser,
    resolveAuthority,
  });
  return {
    request,
    claims,
    meta,
    fresh,
    authority,
    decode,
    getFreshUser,
    resolveAuthority,
    adapter,
  };
}

describe("disabled financial owner identity adapter (#627)", () => {
  it.each(["DRIVER", "ADVERTISER"] as const)(
    "requires fresh identity and durable authority for %s",
    async (role) => {
      const f = fixture(role);
      const identity = {
        authUserId: AUTH,
        sessionId: SESSION,
        role,
        entityId: ENTITY,
      };
      await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
        kind: "identity-verified",
        ...identity,
      });
      expect(f.getFreshUser).toHaveBeenCalledWith("fixture.header.signature");
      expect(f.resolveAuthority).toHaveBeenCalledWith(
        identity,
        role === "ADVERTISER" ? CORRELATION : undefined,
      );
      // A later call is a new authorization decision, even with the same bearer.
      f.resolveAuthority.mockResolvedValueOnce({
        ...f.authority,
        accessActive: false,
      });
      await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
        kind: "denied",
        status: 403,
      });
      expect(f.getFreshUser).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    "legacy",
    "no-user",
    "duplicate",
    "mismatch",
    "malformed",
    "dev",
    "expired",
    "pairing",
    "wrong-subject",
    "no-session",
  ] as const)(
    "rejects %s before fresh Auth and durable lookup",
    async (kind) => {
      const f = fixture();
      switch (kind) {
        case "legacy":
          f.request.supabaseSessionVerified = undefined;
          break;
        case "no-user":
          f.request.user = undefined;
          break;
        case "duplicate":
          f.request.rawHeaders = [
            "Authorization",
            BEARER,
            "authorization",
            BEARER,
          ];
          break;
        case "mismatch":
          f.request.rawHeaders = [
            "Authorization",
            "Bearer other.header.signature",
          ];
          break;
        case "malformed":
          f.request.headers.authorization = BEARER + "\n";
          f.request.rawHeaders = ["Authorization", BEARER + "\n"];
          break;
        case "expired":
          f.decode.mockReturnValue({ ...f.claims, exp: 1 });
          break;
        case "pairing":
          f.decode.mockReturnValue({ ...f.claims, type: "pairing" });
          break;
        case "wrong-subject":
          f.decode.mockReturnValue({ ...f.claims, sub: OTHER });
          break;
        case "no-session":
          f.decode.mockReturnValue({ ...f.claims, session_id: undefined });
          break;
      }
      await expect(
        f.adapter.verify(f.request, kind === "dev"),
      ).resolves.toEqual({
        kind: "denied",
        status: 401,
      });
      expect(f.getFreshUser).not.toHaveBeenCalled();
      expect(f.resolveAuthority).not.toHaveBeenCalled();
    },
  );

  it.each([
    "role",
    "entity",
    "subject",
    "anonymous",
    "invalid",
    "unavailable",
  ] as const)("fails closed on fresh Auth %s", async (kind) => {
    const f = fixture();
    if (kind === "invalid" || kind === "unavailable") {
      f.getFreshUser.mockResolvedValue({ kind });
    } else {
      f.getFreshUser.mockResolvedValue({
        kind: "verified",
        user: {
          id: kind === "subject" ? OTHER : AUTH,
          is_anonymous: kind === "anonymous",
          app_metadata: {
            ...f.meta,
            role: kind === "role" ? "ADVERTISER" : "DRIVER",
            entityId: kind === "entity" ? OTHER : ENTITY,
          },
        },
      });
    }
    const status =
      kind === "unavailable"
        ? 503
        : kind === "role" || kind === "entity"
          ? 403
          : 401;
    await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
      kind: "denied",
      status,
    });
    expect(f.resolveAuthority).not.toHaveBeenCalled();
  });

  it("ignores decoded application metadata, using fresh server metadata instead", async () => {
    const f = fixture();
    f.decode.mockReturnValue({
      ...f.claims,
      app_metadata: { role: "ADMIN", entityId: OTHER },
    });
    await expect(f.adapter.verify(f.request, false)).resolves.toMatchObject({
      kind: "identity-verified",
      role: "DRIVER",
      entityId: ENTITY,
    });
  });

  it("denies fresh uncorrelated advertiser and correlated driver", async () => {
    for (const role of ["ADVERTISER", "DRIVER"] as const) {
      const f = fixture(role);
      f.getFreshUser.mockResolvedValue({
        kind: "verified",
        user: {
          id: AUTH,
          is_anonymous: false,
          app_metadata: {
            role,
            entityId: ENTITY,
            tad_onboarding_reservation:
              role === "DRIVER" ? CORRELATION : undefined,
          },
        },
      });
      await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
        kind: "denied",
        status: 403,
      });
      expect(f.resolveAuthority).not.toHaveBeenCalled();
    }
  });

  it.each([
    "link-subject",
    "link-entity",
    "link-kind",
    "session-subject",
    "session-id",
    "revoked-session",
    "revoked-account",
    "missing-authority",
    "correlation",
  ] as const)("denies incompatible durable authority: %s", async (kind) => {
    const f = fixture(kind === "correlation" ? "ADVERTISER" : "DRIVER");
    const authority = f.authority;
    if (kind === "missing-authority")
      f.resolveAuthority.mockResolvedValue({ kind: "denied" });
    else {
      if (kind === "link-subject") authority.link.authUserId = OTHER;
      if (kind === "link-entity") authority.link.entityId = OTHER;
      if (kind === "link-kind")
        authority.link = {
          kind: "advertiser-committed-link",
          authUserId: AUTH,
          entityId: ENTITY,
          correlation: CORRELATION,
        };
      if (kind === "session-subject") authority.session.authUserId = OTHER;
      if (kind === "session-id") authority.session.sessionId = OTHER;
      if (kind === "revoked-session") authority.session.active = false;
      if (kind === "revoked-account") authority.accessActive = false;
      if (kind === "correlation")
        authority.link = {
          kind: "advertiser-committed-link",
          authUserId: AUTH,
          entityId: ENTITY,
          correlation: "b".repeat(64),
        };
      f.resolveAuthority.mockResolvedValue(authority);
    }
    await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
      kind: "denied",
      status: 403,
    });
  });

  it("fails closed on unavailable or throwing ports without leaking details", async () => {
    const f = fixture();
    f.getFreshUser.mockRejectedValueOnce(new Error("fixture network failure"));
    await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
      kind: "denied",
      status: 503,
    });
    expect(f.resolveAuthority).not.toHaveBeenCalled();
    f.resolveAuthority.mockResolvedValueOnce({ kind: "unavailable" });
    await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
      kind: "denied",
      status: 503,
    });
    f.resolveAuthority.mockRejectedValueOnce(
      new Error("fixture database failure"),
    );
    await expect(f.adapter.verify(f.request, false)).resolves.toEqual({
      kind: "denied",
      status: 503,
    });
  });
});
