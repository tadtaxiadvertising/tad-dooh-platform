/** #727 candidate. Not registered in NestJS; grants no financial permission. */
export type ExistingPrincipal = { id: string; role: string };
export type FreshAuthResult =
  | {
      kind: "verified";
      user: { id: string; app_metadata?: Record<string, unknown> };
    }
  | { kind: "invalid" }
  | { kind: "unavailable" };
export type FreshAuth = (bearer: string) => Promise<FreshAuthResult>;
export type DecodeClaims = (bearer: string) => unknown;
export type IdentityDecision =
  | { kind: "identity-verified"; authUserId: string; sessionId: string }
  | { kind: "denied"; status: 401 | 403 | 503 };

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bearerPattern =
  /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const denied = (status: 401 | 403 | 503): IdentityDecision => ({
  kind: "denied",
  status,
});
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

/**
 * Reuse an already authenticated principal, then require fresh server Auth.
 * Decoded claims cannot independently authorize an actor.
 * sessionId is correlation only, not proof of a live session.
 * Durable authorization/revocation and tenant checks remain required.
 */
export async function verifyReconciliationAdminIdentity(input: {
  authorization: unknown;
  principal: ExistingPrincipal | undefined;
  devBypassEnabled: boolean;
  decode: DecodeClaims;
  getFreshUser: FreshAuth;
}): Promise<IdentityDecision> {
  if (input.devBypassEnabled) return denied(401);
  const principal = input.principal;
  if (!principal || !isUuid(principal.id)) return denied(401);
  if (principal.role !== "ADMIN") return denied(403);
  const match =
    typeof input.authorization === "string" &&
    bearerPattern.exec(input.authorization);
  if (!match || match[0] !== input.authorization || !match[1])
    return denied(401);
  const token = match[1];
  let claims: unknown;
  try {
    claims = input.decode(token);
  } catch {
    return denied(401);
  }
  if (
    !isRecord(claims) ||
    claims.type === "pairing" ||
    claims.role !== "authenticated" ||
    claims.aud !== "authenticated" ||
    claims.sub !== principal.id ||
    !isUuid(claims.session_id)
  )
    return denied(401);
  let fresh: FreshAuthResult;
  try {
    fresh = await input.getFreshUser(token);
  } catch {
    return denied(503);
  }
  if (fresh.kind === "unavailable") return denied(503);
  if (
    fresh.kind !== "verified" ||
    !isUuid(fresh.user.id) ||
    fresh.user.id !== principal.id
  )
    return denied(401);
  if (fresh.user.app_metadata?.role !== "ADMIN") return denied(403);
  return {
    kind: "identity-verified",
    authUserId: fresh.user.id,
    sessionId: claims.session_id,
  };
}
