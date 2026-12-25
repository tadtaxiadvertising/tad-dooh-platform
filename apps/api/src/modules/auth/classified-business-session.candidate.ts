import type { PrismaClient } from "@prisma/client";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { SupabaseService } from "../supabase/supabase.service";
import { assertCommittedDriverSession } from "./committed-driver-session";
import { resolveHistoricalAdvertiserLink } from "./financial-advertiser-link";
import { createRegistryAdvertiserLinkAuthority } from "./registry-advertiser-link-authority.candidate";
import { BUSINESS_RULES } from "../../common/constants/business-rules";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type BusinessRole = "ADMIN" | "ADVERTISER" | "DRIVER";
type Decision =
  | {
      kind: "authorized";
      authUserId: string;
      role: BusinessRole;
      entityId: string;
    }
  | { kind: "denied" | "unavailable" };

/**
 * AUTH-013 admission candidate only. No existing guard or role writer calls
 * this function yet. Deploy the registry and reconcile accounts first.
 * Positive enrollment is mandatory even when provider markers disappear.
 * No role inference, profile creation, metadata mutation or session issuance.
 */
export async function verifyClassifiedBusinessSession(
  provider: Pick<SupabaseService, "createIsolatedAnonClient">,
  prisma: Pick<PrismaClient, "$transaction">,
  token: unknown,
): Promise<Decision> {
  if (typeof token !== "string" || token.length > 8192) {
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
    if (!client) return { kind: "unavailable" };
    const verified = await client.auth.getUser(token);
    const user = verified.data?.user;
    const meta = user?.app_metadata;
    const tokenMeta = claims.app_metadata;
    const role = meta?.role;
    const entityId = meta?.entityId;
    if (
      verified.error ||
      !user ||
      !meta ||
      user.id !== claims.sub ||
      user.is_anonymous !== false ||
      (role !== "ADMIN" && role !== "ADVERTISER" && role !== "DRIVER") ||
      typeof entityId !== "string" ||
      !uuid.test(entityId) ||
      meta.tad_driver_registration !== undefined ||
      tokenMeta?.tad_driver_registration !== undefined ||
      tokenMeta?.role !== role ||
      tokenMeta?.entityId !== entityId ||
      tokenMeta?.tad_driver_activation !== meta.tad_driver_activation ||
      (role !== "DRIVER" && meta.tad_driver_activation !== undefined)
    ) {
      return { kind: "denied" };
    }
    return await prisma.$transaction(
      async (tx): Promise<Decision> => {
        // One consistent read snapshot. This is admission, not a replacement
        // for resource ownership/revocation checks at protected writes.
        const rows = await tx.$queryRaw<
          Array<{
            origin: string;
            registration_correlation: string | null;
            state: string;
            entity_id: string | null;
          }>
        >`
          SELECT origin, registration_correlation, state, entity_id
          FROM public.auth_subject_registry
          WHERE auth_subject = CAST(${user.id} AS uuid)
        `;
        const classification = rows[0];
        if (
          !classification ||
          classification.state !== "BOUND" ||
          classification.entity_id !== entityId ||
          classification.origin !==
            (role === "DRIVER" ? "DRIVER_REGISTRATION" : role)
        ) {
          return { kind: "denied" };
        }
        if (role === "DRIVER") {
          if (
            classification.registration_correlation !==
              meta.tad_driver_activation ||
            meta.tad_onboarding_reservation !== undefined ||
            tokenMeta?.tad_onboarding_reservation !== undefined
          ) {
            return { kind: "denied" };
          }
          await assertCommittedDriverSession(
            tx,
            meta.tad_driver_activation,
            user.id,
            role,
            entityId,
          );
        } else {
          const correlation =
            classification.registration_correlation ?? undefined;
          if (
            meta.tad_onboarding_reservation !== correlation ||
            tokenMeta?.tad_onboarding_reservation !== correlation ||
            (role === "ADMIN" && correlation !== undefined)
          ) {
            return { kind: "denied" };
          }
          if (role === "ADMIN") {
            const admin = await tx.user.findUnique({
              where: { id: entityId },
              select: { role: true },
            });
            if (admin?.role !== "ADMIN") return { kind: "denied" };
          } else {
            if (correlation !== undefined) {
              const link = await resolveHistoricalAdvertiserLink(
                tx,
                createRegistryAdvertiserLinkAuthority(tx),
                user.id,
                entityId,
                correlation,
              );
              if (link.kind !== "advertiser-committed-link") {
                return { kind: link.kind };
              }
            }
            const advertiser = await tx.advertiser.findUnique({
              where: { id: entityId },
              select: { status: true },
            });
            if (
              advertiser?.status !== BUSINESS_RULES.STATUS.ADVERTISER.ACTIVE
            ) {
              return { kind: "denied" };
            }
          }
        }
        return { kind: "authorized", authUserId: user.id, role, entityId };
      },
      { isolationLevel: "RepeatableRead" },
    );
  } catch (error: unknown) {
    return {
      kind:
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
          ? "denied"
          : "unavailable",
    };
  }
}
