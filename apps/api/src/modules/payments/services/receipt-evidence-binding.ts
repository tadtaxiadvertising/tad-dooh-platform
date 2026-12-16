import { randomUUID } from "node:crypto";
import {
  assertReceiptBytesMatch,
  type ReceiptByteDigest,
} from "./receipt-byte-integrity";

// Proposed namespace only. This module does not provision storage.
const RECEIPT_BUCKET = "payment-receipts";
const RECEIPT_KEY =
  /^receipts\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface ReceiptObjectIdentity {
  readonly bucket: string;
  readonly key: string;
}

export interface ReceiptEvidenceBinding {
  readonly paymentIntentId: string;
  readonly evidenceId: string;
  readonly submittedAt: string;
  readonly object: ReceiptObjectIdentity;
  readonly digest: ReceiptByteDigest;
}

/** Generate an opaque candidate key; storage must enforce create-only writes. */
export function createReceiptObjectIdentity(): ReceiptObjectIdentity {
  return { bucket: RECEIPT_BUCKET, key: `receipts/${randomUUID()}` };
}

function assertValidBinding(binding: ReceiptEvidenceBinding): void {
  const { paymentIntentId, evidenceId, submittedAt, object, digest } = binding;
  if (
    typeof paymentIntentId !== "string" ||
    !paymentIntentId.trim() ||
    typeof evidenceId !== "string" ||
    !evidenceId.trim()
  ) {
    throw new Error("RECEIPT_INVALID_EVIDENCE_IDENTITY");
  }

  if (
    typeof submittedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(submittedAt) ||
    !Number.isFinite(Date.parse(submittedAt)) ||
    new Date(submittedAt).toISOString() !== submittedAt
  ) {
    throw new Error("RECEIPT_INVALID_EVIDENCE_VERSION");
  }

  if (
    !object ||
    object.bucket !== RECEIPT_BUCKET ||
    typeof object.key !== "string" ||
    object.key.length !== 45 ||
    !RECEIPT_KEY.test(object.key)
  ) {
    throw new Error("RECEIPT_INVALID_OBJECT_IDENTITY");
  }
  if (!digest) {
    throw new Error("RECEIPT_INVALID_EXPECTED_DIGEST");
  }
  assertReceiptBytesMatch(digest, digest);
}

/**
 * Both bindings must be resolved from trusted server records, not request JSON.
 * Equality is not an authorization decision or a guarantee of storage immutability.
 */
export function assertReceiptEvidenceBindingMatches(
  current: ReceiptEvidenceBinding,
  reviewed: ReceiptEvidenceBinding,
): void {
  assertValidBinding(current);
  assertValidBinding(reviewed);

  if (
    current.paymentIntentId !== reviewed.paymentIntentId ||
    current.evidenceId !== reviewed.evidenceId ||
    current.submittedAt !== reviewed.submittedAt ||
    current.object.bucket !== reviewed.object.bucket ||
    current.object.key !== reviewed.object.key
  ) {
    throw new Error("RECEIPT_EVIDENCE_BINDING_CONFLICT");
  }
  assertReceiptBytesMatch(current.digest, reviewed.digest);
}
