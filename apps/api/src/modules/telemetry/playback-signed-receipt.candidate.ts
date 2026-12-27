import { createHash, createPublicKey, verify } from "node:crypto";
import { ForbiddenException } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PlaybackReceiptAdapterCandidate } from "./playback-receipt-adapter.candidate";

type Proof = Readonly<{
  deviceRowId: string;
  generation: string;
  issuedAtMs: number;
  publicKeySpki: string;
  signature: string;
}>;

const purpose = "TAD-POP-SIGNED-RECEIPT-V1";
const maxBodyBytes = 1024 * 1024;
const maxAgeMs = 60_000;

function deny(): never {
  throw new ForbiddenException("POP_SIGNED_PROOF_DENIED");
}

function canonicalBytes(value: unknown, size: number): Buffer | null {
  if (typeof value !== "string" || value.length > size * 2) return null;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === size && bytes.toString("base64url") === value
    ? bytes
    : null;
}

export function signedPlaybackBytes(
  proof: Pick<Proof, "deviceRowId" | "generation" | "issuedAtMs">,
  body: Buffer,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      purpose,
      proof.deviceRowId,
      proof.generation,
      proof.issuedAtMs,
      createHash("sha256").update(body).digest("hex"),
    ]),
    "utf8",
  );
}

export type AuthenticatedPlaybackBinding = Readonly<{
  deviceRowId: string;
  generation: string;
  deviceId: string;
  driverId: string;
  fingerprint: string;
  expiresAtMs: number;
}>;

type Binding = {
  deviceId: string;
  driverId: string;
  fingerprint: string;
};

// Unwired candidate. First-generation binding is immutable and independently
// approved; no public enrollment or automatic association is provided here.
// The exact same signed body can replay briefly: durable receipt IDs dedupe.
// This is NOT a general-purpose token, and does not grant financial eligibility.
export class SignedPlaybackReceiptCandidate {
  private readonly adapter: PlaybackReceiptAdapterCandidate;

  constructor(protected readonly prisma: PrismaClient) {
    this.adapter = new PlaybackReceiptAdapterCandidate(prisma);
  }

  protected acceptsGeneration(value: unknown): boolean {
    return value === "1";
  }

  protected resolveBindings(
    deviceRowId: string,
    _generation: string,
  ): Promise<Binding[]> {
    return this.prisma.$queryRaw<Binding[]>`
      SELECT d.device_id AS "deviceId", a.driver_id AS "driverId",
        b.key_fingerprint AS fingerprint
      FROM public.device_playback_first_key_binding b
      JOIN public.device_credential_authority a
        ON a.device_row_id = b.device_row_id AND a.generation = b.generation
        AND a.driver_id = b.driver_id
      JOIN public.devices d ON d.id = a.device_row_id
      WHERE b.device_row_id = ${deviceRowId}::uuid
        AND b.generation = 1 AND a.revoked_at IS NULL
        AND d.driver_id_text_217 = a.driver_id
        AND d.status_enum_217 = 'OPERATIVO'
    `;
  }

  async receive(proof: Proof, rawBody: Buffer) {
    return this.receiveBound(proof, rawBody);
  }

  // Only the independently verified credential adapter may supply this scope.
  async receiveAuthenticated(
    proof: Proof,
    rawBody: Buffer,
    credential: AuthenticatedPlaybackBinding,
  ) {
    return this.receiveBound(proof, rawBody, { ...credential });
  }

  private async receiveBound(
    proof: Proof,
    rawBody: Buffer,
    credential?: AuthenticatedPlaybackBinding,
  ) {
    const bound = { ...proof };
    const now = Date.now();
    if (
      typeof bound.deviceRowId !== "string" ||
      bound.deviceRowId.length !== 36 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        bound.deviceRowId,
      ) ||
      !this.acceptsGeneration(bound.generation) ||
      !Number.isSafeInteger(bound.issuedAtMs) ||
      bound.issuedAtMs > now ||
      bound.issuedAtMs <= now - maxAgeMs ||
      !Buffer.isBuffer(rawBody) ||
      rawBody.length < 1 ||
      rawBody.length > maxBodyBytes
    ) {
      return deny();
    }
    if (
      credential &&
      (credential.deviceRowId !== bound.deviceRowId ||
        credential.generation !== bound.generation ||
        !Number.isSafeInteger(credential.expiresAtMs) ||
        credential.expiresAtMs <= now)
    ) {
      return deny();
    }
    const body = Buffer.from(rawBody);
    const der = canonicalBytes(bound.publicKeySpki, 91);
    const signature = canonicalBytes(bound.signature, 64);
    if (!der || !signature) return deny();

    // The fingerprint comes from a durable server record, never the caller.
    const bindings = await this.resolveBindings(
      bound.deviceRowId,
      bound.generation,
    );
    if (bindings.length !== 1) return deny();
    const binding = bindings[0];
    if (
      credential &&
      (credential.deviceId !== binding.deviceId ||
        credential.driverId !== binding.driverId ||
        credential.fingerprint !== binding.fingerprint ||
        credential.expiresAtMs <= Date.now())
    ) {
      return deny();
    }
    let events: unknown;
    try {
      const key = createPublicKey({ key: der, format: "der", type: "spki" });
      if (
        key.asymmetricKeyType !== "ec" ||
        key.asymmetricKeyDetails?.namedCurve !== "prime256v1" ||
        !key.export({ format: "der", type: "spki" }).equals(der) ||
        createHash("sha256").update(der).digest("hex") !==
          binding.fingerprint ||
        !verify(
          "sha256",
          signedPlaybackBytes(bound, body),
          { key, dsaEncoding: "ieee-p1363" },
          signature,
        ) ||
        bound.issuedAtMs <= Date.now() - maxAgeMs
      ) {
        return deny();
      }
      events = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(body),
      );
    } catch {
      return deny();
    }
    // The adapter rechecks current device and generation under shared locks.
    // Binding is immutable and generation cannot be reused under the lifecycle
    // fence. A complete deployment MUST install that fence and trusted writer.
    return this.adapter.receive(
      {
        deviceRowId: bound.deviceRowId,
        generation: bound.generation,
        deviceId: binding.deviceId,
        driverId: binding.driverId,
      },
      events,
      credential?.expiresAtMs,
    );
  }
}

// Unwired alternative: requires the verified history, immutable reservation,
// durable challenge material and monotonic authority fence. The original
// first-generation candidate and its standalone rehearsal remain unchanged.
export class RotatedSignedPlaybackReceiptCandidate extends SignedPlaybackReceiptCandidate {
  protected override acceptsGeneration(value: unknown): boolean {
    return (
      typeof value === "string" &&
      /^[1-9][0-9]{0,18}$/.test(value) &&
      BigInt(value) <= 9223372036854775807n &&
      BigInt(value).toString() === value
    );
  }

  protected override resolveBindings(
    deviceRowId: string,
    generation: string,
  ): Promise<Binding[]> {
    return this.prisma.$queryRaw<Binding[]>`
      SELECT d.device_id AS "deviceId", b.driver_id AS "driverId",
        b.key_fingerprint AS fingerprint
      FROM public.fixture_playback_signed_current_key b
      JOIN public.devices d ON d.id = b.device_row_id
      WHERE b.device_row_id = ${deviceRowId}::uuid
        AND b.generation = ${BigInt(generation)}::bigint
    `;
  }
}
