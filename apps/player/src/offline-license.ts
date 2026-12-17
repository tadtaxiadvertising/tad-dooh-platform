export type OfflineLicenseRecord = {
  token: string;
  deviceId: string;
  expiresAt: number;
};

/** Consistency check only. Decoding a JWT does not authenticate its signature. */
export function readOfflineLicense(
  raw: string | null,
  deviceId: string,
  now = Date.now(),
): OfflineLicenseRecord | null {
  if (!raw || !deviceId || !Number.isFinite(now) || raw.length > 32_768) {
    return null;
  }
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.deviceId !== undefined && data.deviceId !== deviceId) return null;
    if (
      typeof data.token !== "string" ||
      !Number.isSafeInteger(data.expiresAt)
    ) {
      return null;
    }
    const parts = data.token.split(".");
    if (
      parts.length !== 3 ||
      parts.some((part: string) => !/^[A-Za-z0-9_-]+$/.test(part))
    ) {
      return null;
    }
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
    const claims = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (
      !claims ||
      claims.deviceId !== deviceId ||
      claims.type !== "OFFLINE_LICENSE" ||
      !Number.isSafeInteger(claims.exp) ||
      !Number.isSafeInteger(claims.exp * 1000)
    ) {
      return null;
    }

    // The local envelope must never extend the token's claimed expiry.
    const expiresAt = Math.min(data.expiresAt, claims.exp * 1000);
    if (expiresAt <= now) return null;
    return { token: data.token, deviceId, expiresAt };
  } catch {
    return null;
  }
}
