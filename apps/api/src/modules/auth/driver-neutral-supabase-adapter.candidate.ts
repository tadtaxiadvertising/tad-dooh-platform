import type { SupabaseService } from "../supabase/supabase.service";
import type { DriverProvisioningPort } from "./driver-provisioning-reservation.candidate";

const correlationPattern = /^[a-f0-9]{64}$/;
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * AUTH-004 isolated adapter. Instantiate only from a trusted server-side
 * reservation winner. No DI registration, controller or live invocation.
 * Real provider configuration, neutral-account guard coverage and a
 * correlated finalizer are required before exposing a registration route.
 */
export function createNeutralDriverProvisioningAdapter(
  supabase: Pick<SupabaseService, "getClient">,
): DriverProvisioningPort {
  return {
    async createNeutralIdentity(input) {
      if (
        !input ||
        typeof input.phone !== "string" ||
        !/^\+1(?:809|829|849)[2-9]\d{6}$/.test(input.phone) ||
        typeof input.password !== "string" ||
        input.password.length < 8 ||
        Buffer.byteLength(input.password, "utf8") > 72 ||
        typeof input.correlation !== "string" ||
        !correlationPattern.test(input.correlation)
      ) {
        return { kind: "unknown" };
      }

      try {
        const client = supabase.getClient();
        const result = await client.auth.admin.createUser({
          phone: input.phone,
          password: input.password,
          phone_confirm: false,
          email_confirm: false,
          app_metadata: {
            role: "GUEST",
            tad_driver_registration: input.correlation,
          },
        });
        const user = result.data?.user;
        const meta = user?.app_metadata;
        if (
          result.error ||
          !user ||
          typeof user.id !== "string" ||
          !uuidPattern.test(user.id) ||
          (user.phone !== input.phone && user.phone !== input.phone.slice(1)) ||
          user.phone_confirmed_at != null ||
          user.is_anonymous !== false ||
          meta?.role !== "GUEST" ||
          meta.tad_driver_registration !== input.correlation ||
          meta.entityId != null ||
          meta.tad_onboarding_reservation !== undefined
        ) {
          // Duplicate phone, inconsistent response and transport failures
          // are uncertain outcomes. Never look up by phone, attach, promote,
          // delete or repeat createUser here.
          return { kind: "unknown" };
        }
        return {
          kind: "created",
          authUserId: user.id,
          correlation: input.correlation,
        };
      } catch {
        // Never forward raw provider errors, which may contain personal data.
        return { kind: "unknown" };
      }
    },
  };
}
