import { createHmac, timingSafeEqual } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { canonicalDriverPhone } from "../auth/driver-phone-session.candidate";

type RecipientContext = {
  payrollId: string;
  driverId: string;
  phone: string;
};
type Fingerprint = { keyId: string; digest: string };
type KeyRing = ReadonlyMap<string, KeyObject>;

const payrollIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const keyIdPattern = /^[a-zA-Z0-9_-]{1,32}$/;
const digestPattern = /^[a-f0-9]{64}$/;

function validContext(context: RecipientContext, keyId: string): boolean {
  return (
    typeof keyId === "string" &&
    keyIdPattern.test(keyId) &&
    typeof context.payrollId === "string" &&
    payrollIdPattern.test(context.payrollId) &&
    typeof context.driverId === "string" &&
    context.driverId.length > 0 &&
    context.driverId.length <= 128 &&
    context.driverId === context.driverId.trim() &&
    typeof context.phone === "string" &&
    canonicalDriverPhone(context.phone) === context.phone
  );
}

function usableKey(keys: KeyRing, keyId: string): KeyObject | undefined {
  const key = keys.get(keyId);
  return key?.type === "secret" && (key.symmetricKeySize ?? 0) >= 32
    ? key
    : undefined;
}

function compute(
  key: KeyObject,
  keyId: string,
  context: RecipientContext,
): string {
  return createHmac("sha256", key)
    .update(
      JSON.stringify([
        "tad-recorded-payroll-recipient:v1",
        "WHATSAPP",
        keyId,
        context.payrollId,
        context.driverId,
        context.phone,
      ]),
      "utf8",
    )
    .digest("hex");
}

/**
 * Unwired candidate. The caller must first establish canonical payroll and
 * recipient evidence. Inject a dedicated key from a reviewed secret store;
 * this helper never reads environment variables or logs contact data.
 */
export function createPayrollRecipientFingerprint(
  keys: KeyRing,
  keyId: string,
  context: RecipientContext,
): Fingerprint {
  if (!validContext(context, keyId)) {
    throw new Error("Invalid recipient fingerprint input");
  }
  const key = usableKey(keys, keyId);
  if (!key) throw new Error("Recipient fingerprint unavailable");
  return { keyId, digest: compute(key, keyId, context) };
}

/**
 * Always verify against the stored key ID. An unavailable historical key
 * is a reconciliation blocker, not permission to claim or send again.
 */
export function verifyPayrollRecipientFingerprint(
  keys: KeyRing,
  stored: Fingerprint,
  context: RecipientContext,
): "matched" | "conflict" | "unavailable" {
  if (
    !validContext(context, stored.keyId) ||
    typeof stored.digest !== "string" ||
    !digestPattern.test(stored.digest)
  ) {
    return "conflict";
  }
  const key = usableKey(keys, stored.keyId);
  if (!key) return "unavailable";
  const actual = compute(key, stored.keyId, context);
  return timingSafeEqual(
    Buffer.from(actual, "hex"),
    Buffer.from(stored.digest, "hex"),
  )
    ? "matched"
    : "conflict";
}
