import {
  assertReceiptBytesMatch,
  measureReceiptBytes,
} from "./receipt-byte-integrity";

const knownDigest =
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

async function* bytes(...parts: string[]): AsyncIterable<Uint8Array> {
  for (const part of parts) yield Buffer.from(part);
}

describe("Receipt byte integrity (isolated)", () => {
  it("computes the known SHA-256 independent of chunk boundaries", async () => {
    const split = await measureReceiptBytes(bytes("a", "bc"), 3);
    const whole = await measureReceiptBytes(bytes("abc"), 3);

    expect(split).toEqual({ size: 3, sha256: knownDigest });
    expect(whole).toEqual(split);
    expect(() => assertReceiptBytesMatch(split, whole)).not.toThrow();
  });

  it("stops on the first oversized chunk and closes the iterator", async () => {
    const closed = jest.fn();
    const furtherRead = jest.fn();
    async function* oversized() {
      try {
        yield Buffer.from("ab");
        yield Buffer.from("cd");
        furtherRead();
        yield Buffer.from("e");
      } finally {
        closed();
      }
    }
    const outcome = measureReceiptBytes(oversized(), 3);
    await expect(outcome).rejects.toThrow("RECEIPT_BYTE_LIMIT_EXCEEDED");
    expect(closed).toHaveBeenCalledTimes(1);
    expect(furtherRead).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Infinity, NaN])(
    "rejects invalid byte limits (%s) before reading",
    async (limit) => {
      const read = jest.fn();
      async function* source() {
        read();
        yield Buffer.from("abc");
      }
      const outcome = measureReceiptBytes(source(), limit);
      await expect(outcome).rejects.toThrow("RECEIPT_INVALID_BYTE_LIMIT");
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("rejects empty files", async () => {
    const outcome = measureReceiptBytes(bytes(""), 3);
    await expect(outcome).rejects.toThrow("RECEIPT_EMPTY");
  });

  it("does not return a digest for an interrupted read", async () => {
    async function* interrupted() {
      yield Buffer.from("ab");
      throw new Error("fixture-read-failure");
    }
    const outcome = measureReceiptBytes(interrupted(), 3);
    await expect(outcome).rejects.toThrow("fixture-read-failure");
  });

  it("rejects equal-size replacement bytes and mismatched sizes", async () => {
    const original = await measureReceiptBytes(bytes("abc"), 4);
    const replacement = await measureReceiptBytes(bytes("abd"), 4);
    const shorter = await measureReceiptBytes(bytes("ab"), 4);
    expect(() => assertReceiptBytesMatch(replacement, original)).toThrow(
      "RECEIPT_BYTE_MISMATCH",
    );
    expect(() => assertReceiptBytesMatch(shorter, original)).toThrow(
      "RECEIPT_BYTE_MISMATCH",
    );
  });

  it("rejects malformed trusted measurements", () => {
    const actual = { size: 3, sha256: knownDigest };
    expect(() =>
      assertReceiptBytesMatch(actual, { size: 3, sha256: "unverified" }),
    ).toThrow("RECEIPT_INVALID_EXPECTED_DIGEST");
    expect(() =>
      assertReceiptBytesMatch(actual, { size: 0, sha256: knownDigest }),
    ).toThrow("RECEIPT_INVALID_EXPECTED_DIGEST");
  });
});
