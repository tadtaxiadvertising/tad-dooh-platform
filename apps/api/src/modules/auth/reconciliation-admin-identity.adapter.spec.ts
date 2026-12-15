import { Test, TestingModule } from "@nestjs/testing";
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import * as jwt from "jsonwebtoken";
import { SupabaseService } from "../supabase/supabase.service";
import { ReconciliationAdminIdentityAdapter } from "./reconciliation-admin-identity.adapter";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const tokenFor = (sub = A, extra: Record<string, unknown> = {}) =>
  jwt.sign(
    { sub, session_id: SESSION, role: "authenticated", ...extra },
    randomBytes(32),
    { audience: "authenticated", expiresIn: "1h" },
  );

const requestFor = (token = tokenFor(), id = A, role = "ADMIN") => ({
  headers: { authorization: "Bearer " + token },
  rawHeaders: ["Authorization", "Bearer " + token],
  user: { id, role, email: "" },
});

const fixtureUser = (id = A, role = "ADMIN") => ({
  id,
  aud: "authenticated",
  role: "authenticated",
  app_metadata: { role },
  user_metadata: {},
  created_at: "2026-01-01T00:00:00Z",
  is_anonymous: false,
});

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("disabled reconciliation identity adapter (#727)", () => {
  let module: TestingModule;
  let adapter: ReconciliationAdminIdentityAdapter;
  let previousBypass: string | undefined;
  let reply: (bearer: string) => Response;
  let anonAvailable: boolean;
  const privileged = jest.fn(() => {
    throw new Error("privileged client prohibited");
  });
  const transport = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.href !== "https://reconciliation.invalid/auth/v1/user") {
        throw new Error("unexpected fixture endpoint");
      }
      return reply(new Headers(init?.headers).get("Authorization") ?? "");
    },
  );

  beforeEach(async () => {
    previousBypass = process.env.ALLOW_DEV_BYPASS;
    delete process.env.ALLOW_DEV_BYPASS;
    transport.mockClear();
    privileged.mockClear();
    anonAvailable = true;
    reply = () => json(fixtureUser());
    // Actual SDK and Nest DI, synthetic HTTP response, never live Auth.
    const client = createClient(
      "https://reconciliation.invalid",
      "fixture-public-key",
      {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
        global: { fetch: transport },
      },
    );
    module = await Test.createTestingModule({
      providers: [
        ReconciliationAdminIdentityAdapter,
        {
          provide: SupabaseService,
          useValue: {
            getAnonClient: () => (anonAvailable ? client : undefined),
            getClient: privileged,
          },
        },
      ],
    }).compile();
    adapter = module.get(ReconciliationAdminIdentityAdapter);
  });

  afterEach(async () => {
    if (previousBypass === undefined) delete process.env.ALLOW_DEV_BYPASS;
    else process.env.ALLOW_DEV_BYPASS = previousBypass;
    await module?.close();
    expect(privileged).not.toHaveBeenCalled();
  });

  it("uses the explicit request bearer and returns identity only", async () => {
    const token = tokenFor();
    expect(await adapter.verify(requestFor(token))).toEqual({
      kind: "identity-verified",
      authUserId: A,
      sessionId: SESSION,
    });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(
      new Headers(transport.mock.calls[0]?.[1]?.headers).get("Authorization"),
    ).toBe("Bearer " + token);
  });

  it("rechecks role on replay rather than caching authorization", async () => {
    const req = requestFor();
    expect((await adapter.verify(req)).kind).toBe("identity-verified");
    reply = () => json(fixtureUser(A, "ADVERTISER"));
    expect(await adapter.verify(req)).toEqual({ kind: "denied", status: 403 });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("denies other roles, duplicate headers and development bypass", async () => {
    expect(await adapter.verify(requestFor(tokenFor(), A, "DRIVER"))).toEqual({
      kind: "denied",
      status: 403,
    });
    const duplicate = requestFor();
    duplicate.rawHeaders.push("authorization", duplicate.headers.authorization);
    expect(await adapter.verify(duplicate)).toEqual({
      kind: "denied",
      status: 401,
    });
    process.env.ALLOW_DEV_BYPASS = "true";
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 401,
    });
    expect(transport).not.toHaveBeenCalled();
  });

  it("denies pairing tokens before fresh authentication", async () => {
    expect(
      await adapter.verify(requestFor(tokenFor(A, { type: "pairing" }))),
    ).toEqual({ kind: "denied", status: 401 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("denies a different identity and ignores user-editable role", async () => {
    reply = () => json(fixtureUser(B));
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 401,
    });
    reply = () =>
      json({
        ...fixtureUser(),
        app_metadata: {},
        user_metadata: { role: "ADMIN" },
      });
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 403,
    });
  });

  it("denies anonymous identity", async () => {
    reply = () => json({ ...fixtureUser(), is_anonymous: true });
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 401,
    });
  });

  it("denies Auth rejection and unavailable public client", async () => {
    reply = () =>
      json({ code: "bad_jwt", message: "synthetic rejection" }, 401);
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 401,
    });
    anonAvailable = false;
    expect(await adapter.verify(requestFor())).toEqual({
      kind: "denied",
      status: 503,
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("keeps concurrent operator identities independent", async () => {
    const first = tokenFor(A);
    const second = tokenFor(B);
    reply = (bearer) => json(fixtureUser(bearer === "Bearer " + first ? A : B));
    expect(
      await Promise.all([
        adapter.verify(requestFor(first, A)),
        adapter.verify(requestFor(second, B)),
      ]),
    ).toEqual([
      { kind: "identity-verified", authUserId: A, sessionId: SESSION },
      { kind: "identity-verified", authUserId: B, sessionId: SESSION },
    ]);
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
