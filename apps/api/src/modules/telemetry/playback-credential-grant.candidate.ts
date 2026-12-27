import { createHash, createPublicKey, verify } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export type PlaybackCredentialChallenge = Readonly<{
  challengeId: string;
  deviceRowId: string;
  deviceId: string;
  driverId: string;
  generation: string;
  fingerprint: string;
  nonce: string;
  issuedAtMs: number;
  expiresAtMs: number;
}>;

type StoredChallenge = Omit<
  PlaybackCredentialChallenge,
  "issuedAtMs" | "expiresAtMs"
> & { issuedAtMs: bigint; expiresAtMs: bigint };

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && value.length === 36 && uuid.test(value);
}

function identifier(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !value.includes("\u0000")
  );
}

function canonicalBytes(value: unknown, length: number): Buffer | null {
  if (typeof value !== "string" || value.length > length * 2) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value
    ? bytes
    : null;
}

export function playbackCredentialChallengeBytes(
  c: PlaybackCredentialChallenge,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      "TAD-POP-CREDENTIAL-GRANT-V1",
      c.challengeId,
      c.deviceRowId,
      c.deviceId,
      c.driverId,
      c.generation,
      c.fingerprint,
      c.nonce,
      c.issuedAtMs,
      c.expiresAtMs,
    ]),
    "utf8",
  );
}

/** Verify the exact server-owned challenge, never a caller-selected binding. */
export function verifyPlaybackCredentialChallenge(
  c: PlaybackCredentialChallenge,
  spki: unknown,
  signature: unknown,
  now: number,
): boolean {
  try {
    if (
      !isUuid(c.challengeId) ||
      !isUuid(c.deviceRowId) ||
      !identifier(c.deviceId) ||
      !identifier(c.driverId) ||
      typeof c.generation !== "string" ||
      !/^[1-9][0-9]{0,18}$/.test(c.generation) ||
      BigInt(c.generation) > 9223372036854775807n ||
      typeof c.fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(c.fingerprint) ||
      !canonicalBytes(c.nonce, 32) ||
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(c.issuedAtMs) ||
      !Number.isSafeInteger(c.expiresAtMs) ||
      c.issuedAtMs < 0 ||
      c.issuedAtMs > now ||
      c.expiresAtMs <= now ||
      c.expiresAtMs - c.issuedAtMs !== 60_000
    ) {
      return false;
    }
    const der = canonicalBytes(spki, 91);
    const proof = canonicalBytes(signature, 64);
    if (!der || !proof) return false;
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    return (
      key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
      key.export({ format: "der", type: "spki" }).equals(der) &&
      createHash("sha256").update(der).digest("hex") === c.fingerprint &&
      verify(
        "sha256",
        playbackCredentialChallengeBytes(c),
        { key, dsaEncoding: "ieee-p1363" },
        proof,
      )
    );
  } catch {
    return false;
  }
}

/**
 * Isolated candidate. The SQL function rechecks immutable fields, current
 * authority and expiry under locks, and consumes the challenge exactly once.
 * No bearer token, signing key, public endpoint or production grants.
 */
export class PlaybackCredentialGrantCandidate {
  constructor(private readonly prisma: Pick<PrismaClient, "$queryRaw">) {}

  async consume(input: unknown): Promise<"COMMITTED_NEW" | "DENIED"> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return "DENIED";
    }
    const value = input as Record<string, unknown>;
    if (
      Object.keys(value).length !== 3 ||
      !["challengeId", "spki", "signature"].every((key) =>
        Object.prototype.hasOwnProperty.call(value, key),
      )
    ) {
      return "DENIED";
    }
    const { challengeId, spki, signature } = value;
    if (
      !isUuid(challengeId) ||
      !canonicalBytes(spki, 91) ||
      !canonicalBytes(signature, 64)
    ) {
      return "DENIED";
    }
    const rows = await this.prisma.$queryRaw<StoredChallenge[]>`
      SELECT challenge_id AS "challengeId",device_row_id AS "deviceRowId",
        device_id AS "deviceId",driver_id AS "driverId",generation::text AS generation,
        fingerprint,nonce,issued_at_ms AS "issuedAtMs",expires_at_ms AS "expiresAtMs"
      FROM public.fixture_pop_credential_challenge WHERE challenge_id=${challengeId}::uuid
    `;
    if (rows.length !== 1) return "DENIED";
    const row = rows[0];
    const challenge = {
      ...row,
      issuedAtMs: Number(row.issuedAtMs),
      expiresAtMs: Number(row.expiresAtMs),
    };
    if (
      !verifyPlaybackCredentialChallenge(challenge, spki, signature, Date.now())
    ) {
      return "DENIED";
    }
    const outcome = await this.prisma.$queryRaw<Array<{ status: string }>>`
      SELECT public.fixture_consume_pop_credential_challenge(
        ${row.challengeId}::uuid,${row.deviceRowId}::uuid,${row.deviceId},${row.driverId},
        ${BigInt(row.generation)}::bigint,${row.fingerprint},${row.nonce},
        ${row.issuedAtMs}::bigint,${row.expiresAtMs}::bigint) AS status
    `;
    return outcome.length === 1 && outcome[0].status === "COMMITTED_NEW"
      ? "COMMITTED_NEW"
      : "DENIED";
  }
}
