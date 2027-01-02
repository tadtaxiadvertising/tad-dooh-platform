import { BUSINESS_RULES } from "../../common/constants/business-rules";
import { resolveRecordedPayrollPhone } from "./payroll-recipient-binding.candidate";

describe("Recorded payroll recipient binding candidate", () => {
  const authId = "10000000-0000-4000-8000-000000000001";
  const driverId = "10000000-0000-4000-8000-000000000002";
  const phone = "+18095550100";
  const correlation = "b".repeat(64);

  function fixture() {
    const driver = {
      id: driverId,
      authUserId: authId,
      phone: "809-555-0100",
      status: BUSINESS_RULES.STATUS.DRIVER.ACTIVE,
      isSimulated: false,
    };
    const user = {
      id: authId,
      phone: "18095550100",
      phone_confirmed_at: "2026-01-01T00:00:00.000Z",
      is_anonymous: false,
      app_metadata: {
        role: "DRIVER",
        entityId: driverId,
        tad_driver_activation: correlation,
      },
    };
    const receipt = {
      driverId: "public-driver-onboarding:single-use:v1",
      path: "/onboarding/driver",
      method: "POST",
      isLocked: false,
      response: JSON.stringify({
        state: "SESSION_READY",
        authUserId: authId,
        driverId,
      }),
    };
    const findDriver = jest.fn().mockResolvedValue(driver);
    const findReceipt = jest.fn().mockResolvedValue(receipt);
    const getUserById = jest.fn().mockResolvedValue({
      data: { user },
      error: null,
    });
    const provider = {
      getClient: jest.fn(() => ({ auth: { admin: { getUserById } } })),
    };
    const prisma = {
      driver: { findUnique: findDriver },
      idempotencyKey: { findUnique: findReceipt },
    };
    const run = () =>
      resolveRecordedPayrollPhone(provider as never, prisma as never, driverId);
    return {
      driver,
      user,
      receipt,
      findDriver,
      findReceipt,
      getUserById,
      run,
    };
  }

  it("resolves only a confirmed linked phone with a durable receipt", async () => {
    const f = fixture();
    await expect(f.run()).resolves.toEqual({ kind: "bound", phone });
    expect(f.getUserById).toHaveBeenCalledTimes(1);
    expect(f.getUserById).toHaveBeenCalledWith(authId);
    expect(f.findReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ where: { key: correlation } }),
    );
    expect(f.findDriver).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["simulated", { isSimulated: true }],
    ["unlinked", { authUserId: null }],
    ["invalid phone", { phone: "invalid" }],
    ["wrong driver", { id: "different" }],
    ["blocked", { status: "BLOCKED" }],
  ])("denies %s local identity", async (_label, change) => {
    const f = fixture();
    Object.assign(f.driver, change);
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
    expect(f.getUserById).not.toHaveBeenCalled();
  });

  it.each([
    ["different subject", { id: "different" }],
    ["anonymous", { is_anonymous: true }],
    ["unconfirmed", { phone_confirmed_at: null }],
    ["invalid confirmation", { phone_confirmed_at: "invalid" }],
    ["future confirmation", { phone_confirmed_at: "9999-01-01" }],
    ["different phone", { phone: "18295550100" }],
    ["staged phone", { new_phone: "18295550100" }],
    ["banned", { banned_until: "9999-01-01" }],
  ])("denies %s provider identity", async (_label, change) => {
    const f = fixture();
    Object.assign(f.user, change);
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
    expect(f.findReceipt).not.toHaveBeenCalled();
  });

  it("denies a different provider entity and a staged activation", async () => {
    const f = fixture();
    f.user.app_metadata.entityId = "different";
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
    const g = fixture();
    Object.assign(g.user.app_metadata, {
      tad_driver_registration: correlation,
    });
    await expect(g.run()).resolves.toEqual({ kind: "denied" });
  });

  it("denies missing or locked durable receipts", async () => {
    const f = fixture();
    f.findReceipt.mockResolvedValueOnce(null);
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
    f.receipt.isLocked = true;
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
  });

  it("denies a phone change after the provider lookup", async () => {
    const f = fixture();
    f.findDriver
      .mockResolvedValueOnce(f.driver)
      .mockResolvedValueOnce(f.driver)
      .mockResolvedValueOnce({ ...f.driver, phone: "8295550100" });
    await expect(f.run()).resolves.toEqual({ kind: "denied" });
  });

  it("does not fall back when the provider is unavailable", async () => {
    const f = fixture();
    f.getUserById.mockRejectedValueOnce(new Error("provider unavailable"));
    await expect(f.run()).resolves.toEqual({ kind: "unavailable" });
    expect(f.findReceipt).not.toHaveBeenCalled();
  });
});
