import { verifyClassifiedBusinessSession } from "../auth/classified-business-session.candidate";
import { verifyDeviceRotationActor } from "./device-rotation-actor.candidate";

jest.mock("../auth/classified-business-session.candidate");

const admit = jest.mocked(verifyClassifiedBusinessSession);
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const C = "00000000-0000-4000-8000-000000000003";
const token = "fixture.payload.signature";
const provider = {} as Parameters<typeof verifyClassifiedBusinessSession>[0];
const prisma = {} as Parameters<typeof verifyClassifiedBusinessSession>[1];
const request = () => ({
  headers: { authorization: "Bearer " + token },
  rawHeaders: ["Authorization", "Bearer " + token],
  user: { id: A, entityId: B, email: "", role: "ADMIN" },
  supabaseSessionVerified: true,
});

describe("unwired classified rotation actor candidate", () => {
  let previousBypass: string | undefined;
  beforeEach(() => {
    previousBypass = process.env.ALLOW_DEV_BYPASS;
    delete process.env.ALLOW_DEV_BYPASS;
    admit.mockReset();
    admit.mockResolvedValue({
      kind: "authorized",
      role: "ADMIN",
      authUserId: A,
      entityId: B,
    });
  });
  afterEach(() => {
    if (previousBypass === undefined) delete process.env.ALLOW_DEV_BYPASS;
    else process.env.ALLOW_DEV_BYPASS = previousBypass;
  });

  it("delegates fresh classified admission and returns identity only", async () => {
    expect(
      await verifyDeviceRotationActor(request(), provider, prisma),
    ).toEqual({
      kind: "identity-verified",
      authUserId: A,
      adminEntityId: B,
    });
    expect(admit).toHaveBeenCalledWith(provider, prisma, token);
  });

  it("rejects unverified, non-admin and bypass requests before admission", async () => {
    const req = request();
    req.supabaseSessionVerified = false;
    expect(await verifyDeviceRotationActor(req, provider, prisma)).toEqual({
      kind: "denied",
    });
    req.supabaseSessionVerified = true;
    req.user.role = "DRIVER";
    expect(await verifyDeviceRotationActor(req, provider, prisma)).toEqual({
      kind: "denied",
    });
    process.env.ALLOW_DEV_BYPASS = "true";
    expect(
      await verifyDeviceRotationActor(request(), provider, prisma),
    ).toEqual({
      kind: "denied",
    });
    expect(admit).not.toHaveBeenCalled();
  });

  it("rejects duplicate or divergent raw authorization headers", async () => {
    const req = request();
    req.rawHeaders.push("authorization", req.headers.authorization);
    expect(await verifyDeviceRotationActor(req, provider, prisma)).toEqual({
      kind: "denied",
    });
    req.rawHeaders = ["Authorization", "Bearer other.payload.signature"];
    expect(await verifyDeviceRotationActor(req, provider, prisma)).toEqual({
      kind: "denied",
    });
    expect(admit).not.toHaveBeenCalled();
  });

  it.each([
    { role: "ADMIN" as const, authUserId: C, entityId: B },
    { role: "ADMIN" as const, authUserId: A, entityId: C },
    { role: "ADVERTISER" as const, authUserId: A, entityId: B },
  ])("rejects a classified principal mismatch (%s)", async (decision) => {
    admit.mockResolvedValue({ kind: "authorized", ...decision });
    expect(
      await verifyDeviceRotationActor(request(), provider, prisma),
    ).toEqual({
      kind: "denied",
    });
  });

  it("does not cache authorization after durable revocation", async () => {
    const req = request();
    expect((await verifyDeviceRotationActor(req, provider, prisma)).kind).toBe(
      "identity-verified",
    );
    admit.mockResolvedValue({ kind: "denied" });
    expect(await verifyDeviceRotationActor(req, provider, prisma)).toEqual({
      kind: "denied",
    });
    expect(admit).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the admission authority is unavailable", async () => {
    admit.mockResolvedValue({ kind: "unavailable" });
    expect(
      await verifyDeviceRotationActor(request(), provider, prisma),
    ).toEqual({
      kind: "unavailable",
    });
    admit.mockRejectedValue(new Error("synthetic private failure"));
    expect(
      await verifyDeviceRotationActor(request(), provider, prisma),
    ).toEqual({
      kind: "unavailable",
    });
  });
});
