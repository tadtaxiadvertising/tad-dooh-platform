/** #627 candidate only. Not registered in NestJS; no payment permission. */
export type OwnerRole = "DRIVER" | "ADVERTISER";
type Identity = {
  authUserId: string;
  sessionId: string;
  role: OwnerRole;
  entityId: string;
};
type Link =
  | { kind: "driver-auth-link"; authUserId: string; entityId: string }
  | {
      kind: "advertiser-committed-link";
      authUserId: string;
      entityId: string;
      correlation: string;
    };

export type FreshOwnerAuth =
  | {
      kind: "verified";
      user: {
        id: string;
        is_anonymous: boolean;
        app_metadata?: Record<string, unknown>;
      };
    }
  | { kind: "invalid" | "unavailable" };

export type CurrentOwnerAuthority =
  | {
      kind: "verified";
      link: Link;
      session: { authUserId: string; sessionId: string; active: boolean };
      accessActive: boolean;
    }
  | { kind: "denied" | "unavailable" };

export interface FinancialIdentityPorts {
  /** Decode only for correlation; never authorize from decoded claims. */
  decode(token: string): unknown;
  /** Fresh configured-project Auth verification, no cached/implicit session. */
  getFreshUser(token: string): Promise<FreshOwnerAuth>;
  /** Independent current durable link, session and security entitlement.
   * Never derive from email, phone, request metadata or getUser alone. */
  resolveAuthority(
    identity: Identity,
    correlation: string | undefined,
  ): Promise<CurrentOwnerAuthority>;
}

export interface FinancialIdentityRequest {
  headers: { authorization?: unknown };
  rawHeaders: readonly string[];
  user?: { id: string; role: string; entityId?: string | null };
  supabaseSessionVerified?: boolean;
}

export type FinancialIdentityDecision =
  | ({ kind: "identity-verified" } & Identity)
  | { kind: "denied"; status: 401 | 403 | 503 };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (v: unknown): v is string =>
  typeof v === "string" && v.length === 36 && uuid.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const denied = (status: 401 | 403 | 503): FinancialIdentityDecision => ({
  kind: "denied",
  status,
});

/** No default ports, no provider, no route. Identity is not ownership. */
export class FinancialOwnerIdentityAdapter {
  constructor(private readonly ports: FinancialIdentityPorts) {}

  async verify(
    request: FinancialIdentityRequest,
    devBypassEnabled: boolean,
  ): Promise<FinancialIdentityDecision> {
    if (devBypassEnabled || request.supabaseSessionVerified !== true)
      return denied(401);
    const user = request.user;
    if (!user || !isUuid(user.id) || !isUuid(user.entityId)) return denied(401);
    if (user.role !== "DRIVER" && user.role !== "ADVERTISER")
      return denied(403);

    const authHeaders = request.rawHeaders.filter(
      (v, i) => i % 2 === 0 && v.toLowerCase() === "authorization",
    );
    const index = request.rawHeaders.findIndex(
      (v, i) => i % 2 === 0 && v.toLowerCase() === "authorization",
    );
    const authorization = request.headers.authorization;
    if (
      request.rawHeaders.length % 2 !== 0 ||
      authHeaders.length !== 1 ||
      request.rawHeaders[index + 1] !== authorization ||
      typeof authorization !== "string" ||
      authorization.length > 8192
    )
      return denied(401);
    const match =
      /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
        authorization,
      );
    if (!match || match[0] !== authorization) return denied(401);
    const token = match[1];
    let claims: unknown;
    try {
      claims = this.ports.decode(token);
    } catch {
      return denied(401);
    }
    if (
      !isRecord(claims) ||
      claims.type !== undefined ||
      claims.purpose !== undefined ||
      claims.role !== "authenticated" ||
      claims.aud !== "authenticated" ||
      claims.sub !== user.id ||
      !isUuid(claims.session_id) ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000
    )
      return denied(401);

    const identity: Identity = {
      authUserId: user.id,
      sessionId: claims.session_id,
      role: user.role,
      entityId: user.entityId,
    };
    try {
      const fresh = await this.ports.getFreshUser(token);
      if (fresh.kind === "unavailable") return denied(503);
      if (
        fresh.kind !== "verified" ||
        fresh.user.id !== identity.authUserId ||
        fresh.user.is_anonymous !== false
      )
        return denied(401);
      const meta = fresh.user.app_metadata;
      if (meta?.role !== identity.role || meta?.entityId !== identity.entityId)
        return denied(403);
      const correlation = meta.tad_onboarding_reservation;
      if (
        identity.role === "ADVERTISER" &&
        (typeof correlation !== "string" ||
          correlation.length !== 64 ||
          !/^[a-f0-9]{64}$/.test(correlation))
      )
        return denied(403);
      // A correlated advertiser identity must never become a driver.
      if (identity.role === "DRIVER" && correlation !== undefined)
        return denied(403);

      const authority = await this.ports.resolveAuthority(
        identity,
        typeof correlation === "string" ? correlation : undefined,
      );
      if (authority.kind === "unavailable") return denied(503);
      if (authority.kind !== "verified") return denied(403);
      const { link, session, accessActive } = authority;
      if (
        link.authUserId !== identity.authUserId ||
        link.entityId !== identity.entityId ||
        session.authUserId !== identity.authUserId ||
        session.sessionId !== identity.sessionId ||
        session.active !== true ||
        accessActive !== true
      )
        return denied(403);
      if (
        identity.role === "DRIVER"
          ? link.kind !== "driver-auth-link"
          : link.kind !== "advertiser-committed-link" ||
            link.correlation !== correlation
      )
        return denied(403);
      return { kind: "identity-verified", ...identity };
    } catch {
      return denied(503);
    }
  }
}
