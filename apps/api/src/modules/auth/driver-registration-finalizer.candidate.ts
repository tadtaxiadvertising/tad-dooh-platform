import type { PrismaClient } from "@prisma/client";
import type { SupabaseService } from "../supabase/supabase.service";
import * as jwt from "jsonwebtoken";
import { canonicalDriverPhone } from "./driver-phone-session.candidate";
import { BUSINESS_RULES } from "../../common/constants/business-rules";

type Decision =
  | { kind: "linked"; driverId: string }
  | { kind: "denied" | "conflict" | "retry-required" };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Unregistered candidate for NEW drivers only. A future trusted provisioning
 * service must reserve the Auth identity and set the server-owned marker;
 * never set it based on a public phone match. No metadata/session writes here.
 * The caller must establish real provider confirmation, rate limits and
 * canonical uniqueness across ALL writers before enabling any public route.
 */
export async function finalizeVerifiedDriverRegistration(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "$transaction">,
  token: unknown,
  fullName: unknown,
): Promise<Decision> {
  if (
    typeof token !== "string" ||
    token.length > 8192 ||
    typeof fullName !== "string" ||
    !fullName.trim() ||
    fullName.trim().length > 150
  ) {
    return { kind: "denied" };
  }
  try {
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
      return { kind: "denied" };
    }

    const client = provider.createIsolatedAnonClient();
    if (!client) return { kind: "retry-required" };
    const verified = await client.auth.getUser(token);
    const user = verified.data.user;
    if (
      verified.error ||
      !user ||
      user.id !== claims.sub ||
      user.is_anonymous !== false ||
      !user.phone_confirmed_at ||
      !Number.isFinite(Date.parse(user.phone_confirmed_at))
    ) {
      return { kind: "denied" };
    }
    const phone = canonicalDriverPhone(user.phone);
    const meta = user.app_metadata;
    if (
      !phone ||
      meta?.tad_driver_registration !== "new-driver:v1" ||
      (meta.role !== undefined && meta.role !== "GUEST") ||
      meta.entityId != null ||
      meta.tad_onboarding_reservation !== undefined
    ) {
      return { kind: "denied" };
    }

    // Auth verification is deliberately outside the transaction. A verified
    // subject, not caller-supplied phone or password, is the recovery key.
    return await prisma.$transaction(
      async (tx): Promise<Decision> => {
        const existing = await tx.driver.findUnique({
          where: { authUserId: user.id },
          select: { id: true, phone: true, authUserId: true },
        });

        // Conservative compatibility probe: even a noncanonical legacy phone
        // blocks creation. Never attach or change the pre-existing Driver.
        // This probe is not a uniqueness guarantee against legacy writers.
        const national = phone.slice(2);
        const international = phone.slice(1);
        const matches = await tx.$queryRaw<
          Array<{ id: string; auth_user_id: string | null }>
        >`
          SELECT id, auth_user_id
          FROM public.drivers
          WHERE regexp_replace(phone, '[^0-9]', '', 'g')
            IN (${national}, ${international})
          LIMIT 2
        `;
        // A concurrent request for this same verified subject may have
        // committed since findUnique. Do not misclassify it as a legacy collision.
        if (
          matches.some(
            (row) =>
              row.auth_user_id !== user.id ||
              (existing !== null && row.id !== existing.id),
          )
        ) {
          return { kind: "conflict" };
        }

        if (existing) {
          return existing.authUserId === user.id && existing.phone === phone
            ? { kind: "linked", driverId: existing.id }
            : { kind: "conflict" };
        }

        // Existing unique keys protect concurrent candidate callers. No
        // UPDATE, UPSERT, DELETE, credential hash, wallet or role is written.
        await tx.driver.createMany({
          data: {
            fullName: fullName.trim(),
            phone,
            authUserId: user.id,
            status: BUSINESS_RULES.STATUS.DRIVER.INITIAL,
            subscriptionPaid: false,
            contractAccepted: false,
            onboardingStatus: BUSINESS_RULES.STATUS.DRIVER.ONBOARDING.TOS_PENDING,
            onboardingStatus:
              BUSINESS_RULES.STATUS.DRIVER.ONBOARDING.TOS_PENDING,
          },
          skipDuplicates: true,
        });
        const committed = await tx.driver.findUnique({
          where: { authUserId: user.id },
          select: { id: true, phone: true, authUserId: true },
        });
        if (
          !committed ||
          committed.phone !== phone ||
          committed.authUserId !== user.id
        ) {
          return { kind: "conflict" };
        }
        return { kind: "linked", driverId: committed.id };
      },
      { isolationLevel: "ReadCommitted" },
    );
  } catch {
    // Unknown DB outcome is NOT evidence of rollback. Preserve Auth and
    // retry the same verified subject. Never compensate by deleting it.
    return { kind: "retry-required" };
  }
}
