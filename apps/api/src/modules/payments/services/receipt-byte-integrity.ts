import { createHash } from "node:crypto";

export interface ReceiptByteDigest {
  readonly size: number;
  readonly sha256: string;
}

/**
 * Pure byte measurement for a future private-storage adapter.
 * The caller must first authorize and resolve an immutable object.
 * No URL fetching, MIME validation, identity verification or persistence.
 */
export async function measureReceiptBytes(
  chunks: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<ReceiptByteDigest> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error("RECEIPT_INVALID_BYTE_LIMIT");
  }

  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) {
      throw new Error("RECEIPT_INVALID_BYTE_CHUNK");
    }
    if (chunk.byteLength > maxBytes - size) {
      throw new Error("RECEIPT_BYTE_LIMIT_EXCEEDED");
    }
    hash.update(chunk);
    size += chunk.byteLength;
  }
  if (size === 0) {
    throw new Error("RECEIPT_EMPTY");
  }
  return { size, sha256: hash.digest("hex") };
}

/**
 * Compare with an independently trusted, server-recorded measurement.
 * A match is evidence of byte equality, not payer identity or payment validity.
 */
export function assertReceiptBytesMatch(
  actual: ReceiptByteDigest,
  expected: ReceiptByteDigest,
): void {
  if (
    !Number.isSafeInteger(expected.size) ||
    expected.size <= 0 ||
    !/^[a-f0-9]{64}$/.test(expected.sha256)
  ) {
    throw new Error("RECEIPT_INVALID_EXPECTED_DIGEST");
  }
  if (actual.size !== expected.size || actual.sha256 !== expected.sha256) {
    throw new Error("RECEIPT_BYTE_MISMATCH");
  }
}
