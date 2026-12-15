import { Injectable } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import { SupabaseService } from "../supabase/supabase.service";
import type { AuthenticatedRequest } from "./auth.types";
import {
  verifyReconciliationAdminIdentity,
  type FreshAuthResult,
  type IdentityDecision,
} from "./reconciliation-admin-identity";

/** #727 candidate: intentionally not registered in any Nest module or route. */
@Injectable()
export class ReconciliationAdminIdentityAdapter {
  constructor(private readonly supabase: SupabaseService) {}

  async verify(
    request: Pick<AuthenticatedRequest, "headers" | "rawHeaders" | "user">,
  ): Promise<IdentityDecision> {
    // Node may discard duplicate Authorization headers when normalizing headers.
    let count = 0;
    let rawAuthorization: string | undefined;
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      if (request.rawHeaders[i]?.toLowerCase() === "authorization") {
        count++;
        rawAuthorization = request.rawHeaders[i + 1];
      }
    }
    if (count !== 1 || rawAuthorization !== request.headers.authorization) {
      return { kind: "denied", status: 401 };
    }

    return verifyReconciliationAdminIdentity({
      authorization: request.headers.authorization,
      principal: request.user,
      devBypassEnabled: process.env.ALLOW_DEV_BYPASS === "true",
      decode: (token) => jwt.decode(token),
      getFreshUser: (token) => this.getFreshUser(token),
    });
  }

  private async getFreshUser(token: string): Promise<FreshAuthResult> {
    // Never fall back to the service-role client or the SDK's implicit session.
    const client = this.supabase.getAnonClient();
    if (!client) return { kind: "unavailable" };
    const { data, error } = await client.auth.getUser(token);
    if (error) {
      return error.status === 401 || error.status === 403
        ? { kind: "invalid" }
        : { kind: "unavailable" };
    }
    const user = data?.user;
    if (!user || user.is_anonymous !== false) return { kind: "invalid" };
    return {
      kind: "verified",
      user: { id: user.id, app_metadata: user.app_metadata },
    };
  }
}
