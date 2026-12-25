import { createHash, createHmac } from "node:crypto";
import { isEmail } from "class-validator";
import type { PrismaClient } from "@prisma/client";

export const advertiserReservationNamespace =
  "public-advertiser-onboarding:single-use:v1";
export const advertiserReservationPath = "/onboarding/advertiser";

export type AdvertiserRecoveryForm = {
  attemptId: string;
  email: string;
  name: string;
  companyName: string;
  phone: string;
  targetCity: string;
  expectedScreens: number;
  campaignMonths?: number;
  includeProduction?: boolean;
  referralCode?: string;
  fileMetadata?: { name: string; size: number; type: string };
};

/** Must originate from trusted server pricing and referral validation. */
export type AdvertiserRecoveryOffer = {
  referrerId: string | null;
  subtotalMinor: number;
};

export type AdvertiserBindingKey = { id: string; secret: Buffer };

function bounded(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Buffer.byteLength(value, "utf8") <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

/**
 * Candidate protocol only. Preserve the existing attempt namespace/key to
 * prevent duplicate provider creation across versions. The versioned HMAC
 * MUST be stored on the original reservation before provider creation.
 * Existing sentinel receipts cannot be retroactively made recoverable.
 * Never bind passwords, tokens or untrusted client budget. File metadata
 * does not establish possession or integrity of the actual media bytes.
 */
export function buildAdvertiserRecoveryBinding(
  key: AdvertiserBindingKey,
  form: AdvertiserRecoveryForm,
  offer: AdvertiserRecoveryOffer,
): { correlation: string; requestHash: string; email: string } | null {
  if (
    !key ||
    typeof key.id !== "string" ||
    !/^[a-z0-9_-]{1,24}$/.test(key.id) ||
    !Buffer.isBuffer(key.secret) ||
    key.secret.length < 32 ||
    !form ||
    typeof form.attemptId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      form.attemptId,
    ) ||
    !bounded(form.email, 254) ||
    !bounded(form.name, 200) ||
    !bounded(form.companyName, 300) ||
    !bounded(form.phone, 64) ||
    !bounded(form.targetCity, 200) ||
    !Number.isSafeInteger(form.expectedScreens) ||
    form.expectedScreens < 1 ||
    form.expectedScreens > 100 ||
    !Number.isSafeInteger(form.campaignMonths ?? 1) ||
    (form.campaignMonths ?? 1) < 1 ||
    (form.campaignMonths ?? 1) > 12 ||
    (form.includeProduction !== undefined &&
      typeof form.includeProduction !== "boolean") ||
    (form.referralCode !== undefined &&
      (typeof form.referralCode !== "string" ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(form.referralCode))) ||
    !offer ||
    !Number.isSafeInteger(offer.subtotalMinor) ||
    offer.subtotalMinor <= 0 ||
    (offer.referrerId !== null && !bounded(offer.referrerId, 128)) ||
    Boolean(form.referralCode) !== (offer.referrerId !== null)
  ) {
    return null;
  }
  const email = form.email.trim().toLowerCase();
  if (!isEmail(email)) return null;

  const file = form.fileMetadata;
  if (
    file !== undefined &&
    (!file ||
      !bounded(file.name, 512) ||
      !bounded(file.type, 128) ||
      !Number.isSafeInteger(file.size) ||
      file.size <= 0)
  ) {
    return null;
  }

  const correlation = createHash("sha256")
    .update(
      JSON.stringify([
        advertiserReservationNamespace,
        form.attemptId.toLowerCase(),
      ]),
    )
    .digest("hex");
  const mac = createHmac("sha256", key.secret)
    .update(
      JSON.stringify([
        "advertiser-form-binding:v2",
        key.id,
        advertiserReservationNamespace,
        correlation,
        email,
        form.name,
        form.companyName,
        form.phone,
        form.targetCity,
        form.expectedScreens,
        form.campaignMonths ?? 1,
        form.includeProduction ?? false,
        form.referralCode ?? null,
        file ? [file.name, file.size, file.type] : null,
        offer.referrerId,
        offer.subtotalMinor,
      ]),
    )
    .digest("hex");
  return { correlation, requestHash: `v2:${key.id}:${mac}`, email };
}

/**
 * Internal reservation gate for future integration. Only the invocation that
 * successfully inserts may proceed to createUser. Never replay this result
 * to an anonymous caller, including after a lost database acknowledgement.
 * Existing v1 attempts share the unique correlation and stay consumed.
 */
export async function reserveBoundAdvertiserRegistration(
  prisma: Pick<PrismaClient, "idempotencyKey">,
  key: AdvertiserBindingKey,
  form: AdvertiserRecoveryForm,
  offer: AdvertiserRecoveryOffer,
): Promise<
  | { kind: "reserved"; correlation: string; requestHash: string }
  | { kind: "denied" | "reconciliation-required" }
> {
  const binding = buildAdvertiserRecoveryBinding(key, form, offer);
  if (!binding) return { kind: "denied" };
  try {
    const result = await prisma.idempotencyKey.createMany({
      data: {
        key: binding.correlation,
        driverId: advertiserReservationNamespace,
        path: advertiserReservationPath,
        method: "POST",
        requestHash: binding.requestHash,
        isLocked: true,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      skipDuplicates: true,
    });
    if (result.count !== 1) return { kind: "reconciliation-required" };
    return {
      kind: "reserved",
      correlation: binding.correlation,
      requestHash: binding.requestHash,
    };
  } catch {
    return { kind: "reconciliation-required" };
  }
}
