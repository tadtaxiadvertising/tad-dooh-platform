import type { AuthenticatedRequest } from "../auth/auth.types";
import { verifyClassifiedBusinessSession } from "../auth/classified-business-session.candidate";

type RequestContext = Pick<
  AuthenticatedRequest,
  "headers" | "rawHeaders" | "user" | "supabaseSessionVerified"
>;
type Admission = Parameters<typeof verifyClassifiedBusinessSession>;
type ActorDecision =
  | { kind: "identity-verified"; authUserId: string; adminEntityId: string }
  | { kind: "denied" | "unavailable" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

/**
 * Unwired #233 candidate. No approval write, token minting or runtime grant.
 * Reuse the classified business admission rather than inventing a second
 * identity authority. A verified actor is NOT permission to rotate a device.
 */
export async function verifyDeviceRotationActor(
  request: RequestContext,
  provider: Admission[0],
  prisma: Admission[1],
): Promise<ActorDecision> {
  if (process.env.ALLOW_DEV_BYPASS === "true") return { kind: "denied" };
  const principal = request.user;
  if (
    request.supabaseSessionVerified !== true ||
    !principal ||
    principal.role !== "ADMIN" ||
    !isUuid(principal.id) ||
    !isUuid(principal.entityId)
  ) {
    return { kind: "denied" };
  }
  // Snapshot the previously verified identity before any async work.
  const { id, entityId } = principal;
  const authorization = request.headers.authorization;
  const rawValues: string[] = [];
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    if (request.rawHeaders[i]?.toLowerCase() === "authorization") {
      rawValues.push(request.rawHeaders[i + 1]);
    }
  }
  if (
    typeof authorization !== "string" ||
    authorization.length > 8199 ||
    rawValues.length !== 1 ||
    rawValues[0] !== authorization
  ) {
    return { kind: "denied" };
  }
  const bearerPattern =
    /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
  const match = bearerPattern.exec(authorization);
  if (!match || match[0] !== authorization) return { kind: "denied" };

  try {
    const decision = await verifyClassifiedBusinessSession(
      provider,
      prisma,
      match[1],
    );
    if (decision.kind !== "authorized") return { kind: decision.kind };
    if (
      decision.role !== "ADMIN" ||
      decision.authUserId !== id ||
      decision.entityId !== entityId
    ) {
      return { kind: "denied" };
    }
    return {
      kind: "identity-verified",
      authUserId: id,
      adminEntityId: entityId,
    };
  } catch {
    return { kind: "unavailable" };
  }
}
