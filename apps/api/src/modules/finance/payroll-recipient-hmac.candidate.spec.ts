import { createSecretKey, randomBytes } from "node:crypto";
import {
  createPayrollRecipientFingerprint,
  verifyPayrollRecipientFingerprint,
} from "./payroll-recipient-hmac.candidate";

describe("Payroll recipient HMAC candidate", () => {
  const context = {
    payrollId: "11111111-1111-4111-8111-111111111111",
    driverId: "22222222-2222-4222-8222-222222222222",
    phone: "+18095550100",
  };
  const oldKey = createSecretKey(randomBytes(32));
  const newKey = createSecretKey(randomBytes(32));
  const oldRing = new Map([["v1", oldKey]]);
  const rotatedRing = new Map([
    ["v1", oldKey],
    ["v2", newKey],
  ]);

  const oldFingerprint = () =>
    createPayrollRecipientFingerprint(oldRing, "v1", context);

  it("produces stable scoped digests without returning contact data", () => {
    const value = oldFingerprint();
    expect(value).toEqual({
      keyId: "v1",
      digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(oldFingerprint()).toEqual(value);
    expect(JSON.stringify(value)).not.toContain(context.phone);
    expect(verifyPayrollRecipientFingerprint(oldRing, value, context)).toBe(
      "matched",
    );
  });

  it.each([
    ["phone", { phone: "+18295550100" }],
    ["payroll", { payrollId: "33333333-3333-4333-8333-333333333333" }],
    ["driver", { driverId: "different-driver" }],
  ])("detects changed %s", (_label, change) => {
    expect(
      verifyPayrollRecipientFingerprint(oldRing, oldFingerprint(), {
        ...context,
        ...change,
      }),
    ).toBe("conflict");
  });

  it("uses the stored key version after rotation, not the active version", () => {
    const old = oldFingerprint();
    const next = createPayrollRecipientFingerprint(
      rotatedRing,
      "v2",
      context,
    );
    expect(next.digest).not.toBe(old.digest);
    expect(verifyPayrollRecipientFingerprint(rotatedRing, old, context)).toBe(
      "matched",
    );
    expect(verifyPayrollRecipientFingerprint(rotatedRing, next, context)).toBe(
      "matched",
    );
    expect(
      verifyPayrollRecipientFingerprint(rotatedRing, {
        ...old,
        keyId: "v2",
      }, context),
    ).toBe("conflict");
  });

  it("fails closed when the historical key is unavailable", () => {
    const retiredRing = new Map([["v2", newKey]]);
    expect(
      verifyPayrollRecipientFingerprint(retiredRing, oldFingerprint(), context),
    ).toBe("unavailable");
    expect(() =>
      createPayrollRecipientFingerprint(retiredRing, "v1", context),
    ).toThrow("Recipient fingerprint unavailable");
  });

  it.each(["not-a-digest", "a".repeat(63), "A".repeat(64)])(
    "rejects malformed stored digest",
    (digest) => {
      expect(
        verifyPayrollRecipientFingerprint(oldRing, {
          keyId: "v1",
          digest,
        }, context),
      ).toBe("conflict");
    },
  );

  it.each([
    { phone: "8095550100" },
    { phone: "+442079460000" },
    { payrollId: "invalid" },
    { driverId: "" },
  ])("rejects noncanonical input", (change) => {
    expect(() =>
      createPayrollRecipientFingerprint(oldRing, "v1", {
        ...context,
        ...change,
      }),
    ).toThrow("Invalid recipient fingerprint input");
  });

  it("rejects a weak key and an invalid key identifier", () => {
    const weakRing = new Map([["v1", createSecretKey(randomBytes(16))]]);
    expect(() =>
      createPayrollRecipientFingerprint(weakRing, "v1", context),
    ).toThrow("Recipient fingerprint unavailable");
    expect(
      verifyPayrollRecipientFingerprint(weakRing, oldFingerprint(), context),
    ).toBe("unavailable");
    expect(() =>
      createPayrollRecipientFingerprint(oldRing, "invalid key", context),
    ).toThrow("Invalid recipient fingerprint input");
  });
});
