import type { KeyObject } from "node:crypto";
import { UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { AuthenticatedPlaybackBinding } from "./playback-signed-receipt.candidate";

function denied(): never {
  throw new UnauthorizedException("POP_DEVICE_CREDENTIAL_DENIED");
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !value.includes("\u0000")
  );
}

/**
 * Unwired, purpose-specific verifier. Public key, issuer and audience are
 * trusted configuration, never taken from the incoming token or headers.
 * No production key, issuance, renewal or legacy credential fallback.
 */
export class PlaybackDeviceCredentialCandidate {
  constructor(
    private readonly publicKey: KeyObject,
    private readonly issuer: string,
    private readonly audience: string,
  ) {
    if (
      publicKey.type !== "public" ||
      publicKey.asymmetricKeyType !== "rsa" ||
      (publicKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      !identifier(issuer) ||
      !identifier(audience)
    ) {
      throw new Error("POP_DEVICE_CREDENTIAL_CONFIG_INVALID");
    }
  }

  verify(token: unknown): AuthenticatedPlaybackBinding {
    if (typeof token !== "string" || token.length > 4096) return denied();
    let claims: jwt.JwtPayload | string;
    try {
      claims = jwt.verify(token, this.publicKey, {
        algorithms: ["RS256"],
        issuer: this.issuer,
        audience: this.audience,
        clockTolerance: 0,
      });
    } catch {
      return denied();
    }
    if (typeof claims !== "object" || claims === null) return denied();
    const now = Math.floor(Date.now() / 1000);
    const { sub, generation, deviceId, driverId, fingerprint, iat, exp } =
      claims;
    if (
      claims.type !== "DEVICE_POP_AUTH_V1" ||
      claims.iss !== this.issuer ||
      claims.aud !== this.audience ||
      typeof sub !== "string" ||
      sub.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        sub,
      ) ||
      typeof generation !== "string" ||
      !/^[1-9][0-9]{0,18}$/.test(generation) ||
      BigInt(generation) > 9223372036854775807n ||
      !identifier(deviceId) ||
      !identifier(driverId) ||
      typeof fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(fingerprint) ||
      typeof iat !== "number" ||
      !Number.isSafeInteger(iat) ||
      iat > now ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(exp) ||
      exp <= now ||
      exp <= iat ||
      exp - iat > 300
    ) {
      return denied();
    }
    return Object.freeze({
      deviceRowId: sub,
      generation,
      deviceId,
      driverId,
      fingerprint,
      expiresAtMs: exp * 1000,
    });
  }
}
