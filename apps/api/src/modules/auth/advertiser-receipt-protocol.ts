import { createHash } from "node:crypto";

export const advertiserReceiptNamespace =
  "public-advertiser-onboarding:single-use:v1";
export const advertiserLegacyRequestHash = createHash("sha256")
  .update(advertiserReceiptNamespace)
  .digest("hex");

/**
 * Validate only the protocol envelope. A v2 string is NOT evidence of a
 * verified HMAC. The original trusted binding must be established by the
 * caller independently of the mutable receipt row.
 */
export function isBoundAdvertiserRequestHash(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^v2:[a-z0-9_-]{1,24}:[a-f0-9]{64}$/.test(value)
  );
}

export function matchesReviewedAdvertiserRequestHash(
  stored: unknown,
  reviewed: unknown,
): boolean {
  if (reviewed === undefined) {
    return stored === advertiserLegacyRequestHash;
  }
  return (
    (reviewed === advertiserLegacyRequestHash ||
      isBoundAdvertiserRequestHash(reviewed)) &&
    stored === reviewed
  );
}
