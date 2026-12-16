import type { IdentityDecision } from "./reconciliation-admin-identity";
import type { ReconciliationAdminIdentityAdapter } from "./reconciliation-admin-identity.adapter";
import {
  RECONCILE_FIXTURE_SQL,
  ReconciliationRequestBridge,
  type ReconciliationParameters,
} from "./reconciliation-request-bridge";

const AUTH = "00000000-0000-4000-8000-000000000001";
const SESSION = "00000000-0000-4000-8000-000000000002";
const INVOICE = "00000000-0000-4000-8000-000000000003";
const ADVERTISER = "00000000-0000-4000-8000-000000000004";
const OTHER = "00000000-0000-4000-8000-000000000005";
const request = {
  headers: { authorization: "Bearer fixture" },
  rawHeaders: ["Authorization", "Bearer fixture"],
  user: { id: AUTH, role: "ADMIN", email: "", entityId: OTHER },
};
const body = {
  advertiserId: ADVERTISER,
  attempt: 1,
  evidenceRef: "provider:fixture-1",
};

describe("disabled reconciliation request bridge (#727)", () => {
  const verify = jest.fn<
    Promise<IdentityDecision>,
    Parameters<ReconciliationAdminIdentityAdapter["verify"]>
  >();
  const query = jest.fn<
    Promise<{ rows: unknown }>,
    [typeof RECONCILE_FIXTURE_SQL, ReconciliationParameters]
  >();
  const bridge = new ReconciliationRequestBridge({ verify }, { query });

  beforeEach(() => {
    verify.mockReset();
    query.mockReset();
    verify.mockResolvedValue({
      kind: "identity-verified",
      authUserId: AUTH,
      sessionId: SESSION,
    });
    query.mockResolvedValue({ rows: [{ outcome: "CONFIRMED" }] });
  });

  it("uses only the verified identity and fixed SQL parameters", async () => {
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "confirmed",
      status: 200,
    });
    expect(verify).toHaveBeenCalledWith(request);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(RECONCILE_FIXTURE_SQL, [
      AUTH,
      SESSION,
      INVOICE,
      ADVERTISER,
      1,
      body.evidenceRef,
    ]);
  });

  it("rechecks identity on replay and does not cache a decision", async () => {
    query.mockResolvedValue({ rows: [{ outcome: "REPLAYED" }] });
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "replayed",
      status: 200,
    });
    verify.mockResolvedValue({ kind: "denied", status: 403 });
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "denied",
      status: 403,
    });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("never reaches SQL on authentication failure or unavailable Auth", async () => {
    for (const status of [401, 403, 503] as const) {
      verify.mockResolvedValue({ kind: "denied", status });
      expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
        kind: "denied",
        status,
      });
    }
    verify.mockRejectedValue(new Error("synthetic transport failure"));
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "denied",
      status: 503,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects malformed or extra client fields before SQL", async () => {
    const invalidBodies: unknown[] = [
      null,
      [],
      {},
      { ...body, actor: OTHER },
      { ...body, sessionId: SESSION },
      { ...body, status: "SENT" },
      { ...body, timestamp: "2026-01-01" },
      { ...body, advertiserId: "not-a-uuid" },
      { ...body, attempt: "1" },
      { ...body, attempt: 0 },
      { ...body, attempt: 4 },
      { ...body, attempt: 1.5 },
      { ...body, evidenceRef: "" },
      { ...body, evidenceRef: "a".repeat(201) },
      { ...body, evidenceRef: "fixture\n" },
      { ...body, evidenceRef: "x'; SELECT 1;" },
    ];
    for (const invalid of invalidBodies) {
      expect(await bridge.reconcile(request, INVOICE, invalid)).toEqual({
        kind: "denied",
        status: 400,
      });
    }
    expect(await bridge.reconcile(request, "invalid", body)).toEqual({
      kind: "denied",
      status: 400,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects malformed verified identity defensively", async () => {
    verify.mockResolvedValue({
      kind: "identity-verified",
      authUserId: AUTH,
      sessionId: "invalid",
    });
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "denied",
      status: 401,
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("uses indistinguishable errors for unavailable and unauthorized resources", async () => {
    for (const code of ["42501", "P0002"]) {
      query.mockRejectedValue({ code, detail: "synthetic private detail" });
      expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
        kind: "denied",
        status: 404,
      });
    }
  });

  it("maps only known conflicts and does not retry uncertain database outcomes", async () => {
    query.mockRejectedValueOnce({ code: "55000" });
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "denied",
      status: 409,
    });
    query.mockRejectedValueOnce({ code: "08006", message: "connection lost" });
    expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
      kind: "denied",
      status: 503,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("fails closed on unexpected database responses", async () => {
    for (const rows of [[], null, [{}], [{ outcome: "SENT" }], [{}, {}]]) {
      query.mockResolvedValue({ rows });
      expect(await bridge.reconcile(request, INVOICE, body)).toEqual({
        kind: "denied",
        status: 503,
      });
    }
  });
});
