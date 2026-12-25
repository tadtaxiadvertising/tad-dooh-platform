import type { PrismaClient } from "@prisma/client";
import type { SupabaseService } from "../supabase/supabase.service";
import { ForbiddenException } from "@nestjs/common";
import { BUSINESS_RULES } from "../../common/constants/business-rules";
import { resolveHistoricalAdvertiserLink } from "./financial-advertiser-link";
import { createRegistryAdvertiserLinkAuthority } from "./registry-advertiser-link-authority.candidate";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Decision =
  | { kind: "eligible"; role: "ADMIN" | "ADVERTISER"; entityId: string }
  | { kind: "denied" | "unavailable" };

/**
 * AUTH-014 pre-write evidence only. Caller must independently authorize the
 * operator and use the exact server-selected subject. Never infer enrollment
 * from email. No external write or actual runtime wiring here.
 * A positive decision cannot outlive revocation or authorize a later write
 * without coordination; provider updates have no database transaction/CAS.
 */
export async function checkClassifiedRoleWrite(
  provider: Pick<SupabaseService, "getClient">,
  prisma: Pick<PrismaClient, "$transaction">,
  subject: string,
  target: { role: "ADMIN" | "ADVERTISER"; entityId: string },
): Promise<Decision> {
  if (
    typeof subject !== "string" ||
    !uuid.test(subject) ||
    !target ||
    (target.role !== "ADMIN" && target.role !== "ADVERTISER") ||
    typeof target.entityId !== "string" ||
    !uuid.test(target.entityId)
  ) {
    return { kind: "denied" };
  }

  // Snapshot caller input before crossing asynchronous boundaries.
  const { role, entityId } = target;
  try {
    const client = provider.getClient();
    if (!client) return { kind: "unavailable" };
    const { data, error } = await client.auth.admin.getUserById(subject);
    const user = data?.user;
    const meta = user?.app_metadata;
    if (
      error ||
      !user ||
      user.id !== subject ||
      user.is_anonymous !== false ||
      !meta ||
      meta.tad_driver_registration !== undefined ||
      meta.tad_driver_activation !== undefined ||
      (meta.role !== undefined &&
        meta.role !== "GUEST" &&
        meta.role !== role) ||
      (meta.entityId != null &&
        (meta.entityId !== entityId || meta.role !== role))
    ) {
      return { kind: "denied" };
    }

    return await prisma.$transaction(
      async (tx): Promise<Decision> => {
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
          WHERE auth_subject = CAST(${subject} AS uuid)
        `;
        const row = rows[0];
        if (
          !row ||
          row.origin !== role ||
          row.state !== "BOUND" ||
          row.entity_id !== entityId ||
          meta.tad_onboarding_reservation !==
            (row.registration_correlation ?? undefined) ||
          (role === "ADMIN" && row.registration_correlation !== null)
        ) {
          return { kind: "denied" };
        }
        if (role === "ADMIN") {
          if (meta.tad_onboarding_reservation !== undefined) {
            return { kind: "denied" };
          }
          const admin = await tx.user.findUnique({
            where: { id: entityId },
            select: { role: true },
          });
          if (admin?.role !== "ADMIN") return { kind: "denied" };
        } else {
          const advertiser = await tx.advertiser.findUnique({
            where: { id: entityId },
            select: { status: true },
          });
          if (advertiser?.status !== BUSINESS_RULES.STATUS.ADVERTISER.ACTIVE) {
            return { kind: "denied" };
          }
          if (row.registration_correlation !== null) {
            const link = await resolveHistoricalAdvertiserLink(
              tx,
              createRegistryAdvertiserLinkAuthority(tx),
              subject,
              entityId,
              row.registration_correlation,
            );
            if (link.kind !== "advertiser-committed-link") {
              return { kind: link.kind };
            }
          }
        }
        return { kind: "eligible", role, entityId };
      },
      { isolationLevel: "RepeatableRead" },
    );
  } catch (error: unknown) {
    return {
      kind: error instanceof ForbiddenException ? "denied" : "unavailable",
    };
  }
}
