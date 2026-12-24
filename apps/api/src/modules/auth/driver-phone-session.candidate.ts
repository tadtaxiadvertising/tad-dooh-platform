import type { PrismaClient } from "@prisma/client";
import { UnauthorizedException } from "@nestjs/common";
import type { SupabaseService } from "../supabase/supabase.service";
import * as jwt from "jsonwebtoken";
import { BUSINESS_RULES } from "../../common/constants/business-rules";
import { assertCommittedDriverSession } from "./committed-driver-session";

type Decision =
  | {
      kind: "verified-session";
      authUserId: string;
      driverId: string;
      accessToken: string;
      refreshToken: string;
    }
  | { kind: "denied" | "unavailable" };

/**
 * Candidate Dominican phone syntax only; not proof of ownership.
 * Do not use this to rewrite legacy accounts or infer their identities.
 */
export function canonicalDriverPhone(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32) return null;
  const match =
    /^(?:\+?1[ -]?)?(?:\((809|829|849)\)|(809|829|849))[ -]?([2-9]\d{2})[ -]?(\d{4})$/.exec(
      value.trim(),
    );
  return match ? "+1" + (match[1] || match[2]) + match[3] + match[4] : null;
}

/**
 * AUTH-002 candidate: existing, reviewed links only. No route, no account
 * provisioning, no claims writes, no fallback to legacy JWT. A future route
 * must separately enforce current per-operation ownership and revocation.
 */
export async function verifyDriverPhoneSession(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "driver" | "idempotencyKey">,
  phone: unknown,
  password: unknown,
): Promise<Decision> {
  const canonical = canonicalDriverPhone(phone);
  if (
    !canonical ||
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 1024
  ) {
    return { kind: "denied" };
  }

  try {
    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "unavailable" };
    const login = await client.auth.signInWithPassword({
      phone: canonical,
      password,
    });
    if (login.error || !login.data.user || !login.data.session)
      return { kind: "denied" };

    const { access_token: accessToken, refresh_token: refreshToken } =
      login.data.session;
    if (!accessToken || !refreshToken) return { kind: "denied" };

    // Decode solely for correlation with a fresh, provider-verified user.
    const claims = jwt.decode(accessToken);
    if (
      !claims ||
      typeof claims === "string" ||
      claims.sub !== login.data.user.id ||
      claims.role !== "authenticated" ||
      claims.aud !== "authenticated" ||
      typeof claims.session_id !== "string" ||
      !claims.session_id ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= Date.now() / 1000 ||
      claims.type !== undefined ||
      claims.purpose !== undefined
    ) {
      return { kind: "denied" };
    }

    const verified = await client.auth.getUser(accessToken);
    const user = verified.data.user;
    if (
      verified.error ||
      !user ||
      user.id !== login.data.user.id ||
      user.is_anonymous !== false ||
      canonicalDriverPhone(user.phone) !== canonical ||
      !user.phone_confirmed_at ||
      !Number.isFinite(Date.parse(user.phone_confirmed_at))
    ) {
      return { kind: "denied" };
    }

    const meta = user.app_metadata;
    if (
      meta?.role !== "DRIVER" ||
      typeof meta.entityId !== "string" ||
      !meta.entityId ||
      meta.tad_onboarding_reservation !== undefined ||
      meta.tad_driver_registration !== undefined ||
      typeof meta.tad_driver_activation !== "string" ||
      !/^[a-f0-9]{64}$/.test(meta.tad_driver_activation) ||
      claims.app_metadata?.role !== "DRIVER" ||
      claims.app_metadata?.entityId !== meta.entityId ||
      claims.app_metadata?.tad_onboarding_reservation !== undefined ||
      claims.app_metadata?.tad_driver_registration !== undefined ||
      claims.app_metadata?.tad_driver_activation !== meta.tad_driver_activation
    ) {
      return { kind: "denied" };
    }

    const driver = await prisma.driver.findUnique({
      where: { authUserId: user.id },
      select: { id: true, authUserId: true, phone: true, status: true },
    });
    const { INITIAL, ACTIVE } = BUSINESS_RULES.STATUS.DRIVER;
    if (
      !driver ||
      driver.authUserId !== user.id ||
      driver.id !== meta.entityId ||
      canonicalDriverPhone(driver.phone) !== canonical ||
      (driver.status !== INITIAL && driver.status !== ACTIVE)
    ) {
      return { kind: "denied" };
    }

    await assertCommittedDriverSession(
      prisma,
      meta.tad_driver_activation,
      user.id,
      "DRIVER",
      driver.id,
    );

    return {
      kind: "verified-session",
      authUserId: user.id,
      driverId: driver.id,
      accessToken,
      refreshToken,
    };
  } catch (error: unknown) {
    if (error instanceof UnauthorizedException) return { kind: "denied" };
    // Do not log provider responses, credentials or bearer tokens.
    return { kind: "unavailable" };
  }
}
