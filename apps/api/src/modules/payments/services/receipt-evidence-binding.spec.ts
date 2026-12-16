import {
  assertReceiptEvidenceBindingMatches,
  createReceiptObjectIdentity,
  type ReceiptEvidenceBinding,
} from "./receipt-evidence-binding";

const reviewed: ReceiptEvidenceBinding = {
  paymentIntentId: "fixture-intent",
  evidenceId: "fixture-evidence",
  submittedAt: "2026-12-16T12:00:00.001Z",
  object: {
    bucket: "payment-receipts",
    key: "receipts/11111111-1111-4111-8111-111111111111",
  },
  digest: { size: 3, sha256: "a".repeat(64) },
};

describe("Receipt evidence binding (isolated)", () => {
  it("accepts an exact server-recorded binding", () => {
    expect(() =>
      assertReceiptEvidenceBindingMatches(reviewed, reviewed),
    ).not.toThrow();
  });

  it("generates opaque distinct object keys without caller input", () => {
    const first = createReceiptObjectIdentity();
    const second = createReceiptObjectIdentity();
    expect(first.bucket).toBe(reviewed.object.bucket);
    expect(first.key).not.toBe(second.key);
    const candidate = { ...reviewed, object: first };
    expect(() =>
      assertReceiptEvidenceBindingMatches(candidate, candidate),
    ).not.toThrow();
  });

  it.each([
    { paymentIntentId: "other-intent" },
    { evidenceId: "other-evidence" },
    { submittedAt: "2026-12-16T12:00:00.002Z" },
    {
      object: {
        ...reviewed.object,
        key: "receipts/22222222-2222-4222-8222-222222222222",
      },
    },
  ])("rejects another intent, evidence, version or object (%p)", (change) => {
    expect(() =>
      assertReceiptEvidenceBindingMatches({ ...reviewed, ...change }, reviewed),
    ).toThrow("RECEIPT_EVIDENCE_BINDING_CONFLICT");
  });

  it.each([
    { size: 4, sha256: reviewed.digest.sha256 },
    { size: 3, sha256: "b".repeat(64) },
  ])("rejects changed bytes for the same object and version (%p)", (digest) => {
    expect(() =>
      assertReceiptEvidenceBindingMatches({ ...reviewed, digest }, reviewed),
    ).toThrow("RECEIPT_BYTE_MISMATCH");
  });

  it.each([
    { ...reviewed.object, bucket: "ads-videos" },
    { ...reviewed.object, key: "../receipt" },
    { ...reviewed.object, key: "https://fixture.invalid/receipt" },
    { ...reviewed.object, key: reviewed.object.key + "?download=true" },
    { ...reviewed.object, key: reviewed.object.key + "\n" },
  ])("rejects invalid object locations (%p)", (object) => {
    const candidate = { ...reviewed, object };
    expect(() =>
      assertReceiptEvidenceBindingMatches(candidate, candidate),
    ).toThrow("RECEIPT_INVALID_OBJECT_IDENTITY");
  });

  it.each([
    "2026-12-16T12:00:00Z",
    "2026-12-16T08:00:00.001-04:00",
    "2026-02-30T12:00:00.001Z",
    "invalid",
  ])(
    "rejects noncanonical or invalid evidence versions (%s)",
    (submittedAt) => {
      const candidate = { ...reviewed, submittedAt };
      expect(() =>
        assertReceiptEvidenceBindingMatches(candidate, candidate),
      ).toThrow("RECEIPT_INVALID_EVIDENCE_VERSION");
    },
  );

  it.each([{ paymentIntentId: "" }, { evidenceId: " " }])(
    "rejects missing evidence identity (%p)",
    (change) => {
      const candidate = { ...reviewed, ...change };
      expect(() =>
        assertReceiptEvidenceBindingMatches(candidate, candidate),
      ).toThrow("RECEIPT_INVALID_EVIDENCE_IDENTITY");
    },
  );

  it("rejects unverified digest placeholders even if they agree", () => {
    const candidate = {
      ...reviewed,
      digest: { size: 3, sha256: "unknown" },
    };
    expect(() =>
      assertReceiptEvidenceBindingMatches(candidate, candidate),
    ).toThrow("RECEIPT_INVALID_EXPECTED_DIGEST");
  });
});
