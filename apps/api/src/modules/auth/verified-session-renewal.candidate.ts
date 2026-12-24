import * as jwt from "jsonwebtoken";
import type { User } from "@supabase/supabase-js";
import type { SupabaseService } from "../supabase/supabase.service";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Expected = {
  subject: string;
  role: "ADMIN" | "ADVERTISER" | "DRIVER";
  entityId: string | null;
  advertiserCorrelation?: string;
  driverCorrelation?: string;
};

type Decision =
  | { kind: "verified"; accessToken: string; refreshToken: string }
  | { kind: "denied" | "unavailable" };

function sessionClaims(token: unknown) {
  if (typeof token !== "string" || !token || token.length > 8192) return null;
  const claims = jwt.decode(token);
  if (
    !claims ||
    typeof claims === "string" ||
    typeof claims.sub !== "string" ||
    !uuid.test(claims.sub) ||
    typeof claims.session_id !== "string" ||
    !uuid.test(claims.session_id) ||
    claims.role !== "authenticated" ||
    claims.aud !== "authenticated" ||
    typeof claims.exp !== "number" ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= Date.now() / 1000 ||
    claims.type !== undefined ||
    claims.purpose !== undefined
  ) {
    return null;
  }
  return claims;
}

/** Correlate an initial provider-issued session before privileged metadata writes. */
export function matchesInitialPasswordSession(
  accessToken: unknown,
  user: User,
  sessionUser: User | undefined,
  refreshToken: unknown,
): boolean {
  try {
    const claims = sessionClaims(accessToken);
    const meta = user.app_metadata;
    return (
      !!claims &&
      user.is_anonymous === false &&
      sessionUser?.is_anonymous === false &&
      claims.sub === user.id &&
      sessionUser.id === user.id &&
      sessionUser.email === user.email &&
      claims.app_metadata?.tad_driver_registration === undefined &&
      claims.app_metadata?.tad_driver_activation === undefined &&
      sessionUser.app_metadata?.tad_driver_registration === undefined &&
      sessionUser.app_metadata?.tad_driver_activation === undefined &&
      claims.app_metadata?.tad_onboarding_reservation ===
        meta?.tad_onboarding_reservation &&
      sessionUser.app_metadata?.tad_onboarding_reservation ===
        meta?.tad_onboarding_reservation &&
      (claims.app_metadata?.role ?? null) === (meta?.role ?? null) &&
      (claims.app_metadata?.entityId ?? null) === (meta?.entityId ?? null) &&
      (sessionUser.app_metadata?.role ?? null) === (meta?.role ?? null) &&
      (sessionUser.app_metadata?.entityId ?? null) ===
        (meta?.entityId ?? null) &&
      typeof refreshToken === "string" &&
      refreshToken.length > 0 &&
      refreshToken.length <= 8192
    );
  } catch {
    return false;
  }
}

function matchesMetadata(
  metadata: Record<string, unknown> | undefined,
  expected: Expected,
): boolean {
  return (
    !!metadata &&
    metadata.role === expected.role &&
    (metadata.entityId ?? null) === expected.entityId &&
    metadata.tad_driver_registration === undefined &&
    metadata.tad_driver_activation === expected.driverCorrelation &&
    metadata.tad_onboarding_reservation === expected.advertiserCorrelation
  );
}

function matchesUser(user: User | null | undefined, expected: Expected) {
  return (
    !!user &&
    user.id === expected.subject &&
    user.is_anonymous === false &&
    matchesMetadata(user.app_metadata, expected)
  );
}

/**
 * The user must be the result of a fresh provider getUser for this exact
 * access token. Decoding only correlates that evidence; it never authenticates.
 */
export function matchesVerifiedBusinessAccess(
  accessToken: unknown,
  user: User,
  authorization: Expected,
): boolean {
  try {
    const claims = sessionClaims(accessToken);
    return (
      !!claims &&
      claims.sub === authorization.subject &&
      matchesMetadata(claims.app_metadata, authorization) &&
      matchesUser(user, authorization)
    );
  } catch {
    return false;
  }
}

/**
 * Caller must have independently authorized the expected business
 * role, entity and receipt. This function does not grant or mutate metadata.
 * Decoded JWTs only correlate provider-verified sessions, never authenticate.
 * The caller must supply an isolated client, not a shared session client.
 */
export async function renewVerifiedBusinessSession(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  originalAccessToken: unknown,
  refreshToken: unknown,
  authorization: Expected,
): Promise<Decision> {
  const expected = { ...authorization };
  if (
    !uuid.test(expected.subject) ||
    !["ADMIN", "ADVERTISER", "DRIVER"].includes(expected.role) ||
    (expected.entityId !== null && !uuid.test(expected.entityId)) ||
    (expected.role !== "ADMIN" && expected.entityId === null) ||
    (expected.advertiserCorrelation !== undefined &&
      (expected.role !== "ADVERTISER" ||
        !/^[a-f0-9]{64}$/.test(expected.advertiserCorrelation))) ||
    (expected.role === "DRIVER"
      ? typeof expected.driverCorrelation !== "string" ||
        !/^[a-f0-9]{64}$/.test(expected.driverCorrelation)
      : expected.driverCorrelation !== undefined) ||
    typeof refreshToken !== "string" ||
    !refreshToken ||
    refreshToken.length > 8192
  ) {
    return { kind: "denied" };
  }

  try {
    const original = sessionClaims(originalAccessToken);
    if (
      !original ||
      typeof originalAccessToken !== "string" ||
      original.sub !== expected.subject ||
      original.app_metadata?.tad_driver_registration !== undefined ||
      original.app_metadata?.tad_driver_activation !==
        expected.driverCorrelation ||
      original.app_metadata?.tad_onboarding_reservation !==
        expected.advertiserCorrelation
    ) {
      return { kind: "denied" };
    }

    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "unavailable" };
    const before = await client.auth.getUser(originalAccessToken);
    if (before.error || !matchesUser(before.data?.user, expected)) {
      return { kind: "denied" };
    }

    const refreshed = await client.auth.refreshSession({
      refresh_token: refreshToken,
    });
    const session = refreshed.data?.session;
    if (
      refreshed.error ||
      !session ||
      !session.refresh_token ||
      session.refresh_token.length > 8192 ||
      !matchesUser(refreshed.data?.user, expected) ||
      !matchesUser(session.user, expected)
    ) {
      return { kind: "denied" };
    }
    const next = sessionClaims(session.access_token);
    if (
      !next ||
      next.sub !== expected.subject ||
      next.session_id !== original.session_id ||
      !matchesMetadata(next.app_metadata, expected)
    ) {
      return { kind: "denied" };
    }
    const after = await client.auth.getUser(session.access_token);
    if (after.error || !matchesUser(after.data?.user, expected)) {
      return { kind: "denied" };
    }
    return {
      kind: "verified",
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
    };
  } catch {
    return { kind: "unavailable" };
  }
}
