import type { AuthenticatedRequest } from "./auth.types";
import type { ReconciliationAdminIdentityAdapter } from "./reconciliation-admin-identity.adapter";

/**
 * #727 disabled candidate. No Nest provider, route, pool or credential.
 * A dedicated restricted connection must implement this port. Never use
 * the general Prisma/service-role connection or accept a client-supplied actor.
 * The fixture function is not a production schema contract.
 */
export const RECONCILE_FIXTURE_SQL =
  "SELECT billing_private_fixture.reconcile_from_auth_session($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::integer, $6::text) AS outcome";

export type ReconciliationParameters = [
  authUserId: string,
  sessionId: string,
  invoiceId: string,
  advertiserId: string,
  attempt: number,
  evidenceRef: string,
];

export interface RestrictedReconciliationConnection {
  // One statement, autocommit; return only after the transaction commits.
  query(
    statement: typeof RECONCILE_FIXTURE_SQL,
    parameters: ReconciliationParameters,
  ): Promise<{ rows: unknown }>;
}

export type ReconciliationDecision =
  | { kind: "confirmed" | "replayed"; status: 200 }
  | { kind: "denied"; status: 400 | 401 | 403 | 404 | 409 | 503 };

type IdentityRequest = Pick<
  AuthenticatedRequest,
  "headers" | "rawHeaders" | "user"
>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const denied = (
  status: 400 | 401 | 403 | 404 | 409 | 503,
): ReconciliationDecision => ({ kind: "denied", status });

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateInput(invoiceId: unknown, body: unknown) {
  if (!isUuid(invoiceId) || !isRecord(body)) return undefined;
  const keys = Object.keys(body);
  if (
    keys.length !== 3 ||
    !["advertiserId", "attempt", "evidenceRef"].every((key) =>
      Object.prototype.hasOwnProperty.call(body, key),
    )
  )
    return undefined;
  const { advertiserId, attempt, evidenceRef } = body;
  if (
    !isUuid(advertiserId) ||
    typeof attempt !== "number" ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    attempt > 3 ||
    typeof evidenceRef !== "string" ||
    evidenceRef.length < 1 ||
    evidenceRef.length > 200 ||
    /[^A-Za-z0-9._:-]/.test(evidenceRef)
  )
    return undefined;
  return { invoiceId, advertiserId, attempt, evidenceRef };
}

function databaseDenial(error: unknown): ReconciliationDecision {
  const code = isRecord(error) ? error.code : undefined;
  // No SQL detail, evidence existence, or tenant identity is returned.
  if (code === "42501" || code === "P0002") return denied(404);
  if (code === "55000") return denied(409);
  return denied(503);
}

export class ReconciliationRequestBridge {
  constructor(
    private readonly identity: Pick<
      ReconciliationAdminIdentityAdapter,
      "verify"
    >,
    private readonly connection: RestrictedReconciliationConnection,
  ) {}

  async reconcile(
    request: IdentityRequest,
    invoiceId: unknown,
    body: unknown,
  ): Promise<ReconciliationDecision> {
    // Authentication is rechecked even for an exact replay.
    // Auth failures are not interpreted as database SQLSTATE errors.
    let identity: Awaited<
      ReturnType<ReconciliationAdminIdentityAdapter["verify"]>
    >;
    try {
      identity = await this.identity.verify(request);
    } catch {
      return denied(503);
    }
    if (identity.kind === "denied") return denied(identity.status);
    if (!isUuid(identity.authUserId) || !isUuid(identity.sessionId))
      return denied(401);
    const input = validateInput(invoiceId, body);
    if (!input) return denied(400);
    try {
      const result = await this.connection.query(RECONCILE_FIXTURE_SQL, [
        identity.authUserId,
        identity.sessionId,
        input.invoiceId,
        input.advertiserId,
        input.attempt,
        input.evidenceRef,
      ]);
      if (!Array.isArray(result.rows) || result.rows.length !== 1)
        return denied(503);
      const row: unknown = result.rows[0];
      if (!isRecord(row)) return denied(503);
      if (row.outcome === "CONFIRMED")
        return { kind: "confirmed", status: 200 };
      if (row.outcome === "REPLAYED") return { kind: "replayed", status: 200 };
      return denied(503);
    } catch (error) {
      return databaseDenial(error);
    }
  }
}
