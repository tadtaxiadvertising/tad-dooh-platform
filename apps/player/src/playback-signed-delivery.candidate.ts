import {
  loadConfirmedRotationDeviceKey,
  loadDeviceKey,
  type DeviceKeyHandle,
  type ExpectedConfirmedKey,
} from "./device-key-storage.candidate";
import { flushIndividualPlayback } from "./playback-individual-delivery.candidate";
import type { PlaybackReceiptScope } from "./playback-individual-storage.candidate";

export type SignedPlaybackProof = Readonly<{
  deviceRowId: string;
  generation: string;
  issuedAtMs: number;
  publicKeySpki: string;
  signature: string;
}>;

// The transport must send the exact UTF-8 body string, not parse/reserialize
// it, to a trusted authenticated API origin with redirects/cache disabled.
type SignedReceiptExchange = (
  proof: SignedPlaybackProof,
  body: string,
) => Promise<Response>;

function base64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Unwired candidate. Fingerprint and scope must come from independently
 * approved credential state. Missing keys never trigger enrollment or
 * replacement. Sign fresh on each delivery; event IDs/times stay unchanged.
 */
export async function flushSignedIndividualPlayback(
  scope: PlaybackReceiptScope,
  expectedFingerprint: string,
  exchange: SignedReceiptExchange,
  limit: number,
): Promise<{ attempted: number; removed: number }> {
  return flushWithKey(
    scope,
    () => loadDeviceKey(expectedFingerprint),
    exchange,
    limit,
  );
}

/** Fixture only; the expected binding and scope require current server auth. */
export async function flushConfirmedSignedIndividualPlayback(
  scope: PlaybackReceiptScope,
  expected: ExpectedConfirmedKey,
  exchange: SignedReceiptExchange,
  limit: number,
): Promise<{ attempted: number; removed: number }> {
  const bound = Object.freeze({ ...scope });
  const identity = Object.freeze({ ...expected });
  if (
    bound.deviceRowId !== identity.deviceRowId ||
    typeof identity.sourceGeneration !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(identity.sourceGeneration) ||
    BigInt(identity.sourceGeneration) >= 9223372036854775807n ||
    (BigInt(identity.sourceGeneration) + 1n).toString() !== bound.generation
  ) {
    throw new Error("POP_SIGNED_SCOPE_CONFLICT");
  }
  return flushWithKey(
    bound,
    () => loadConfirmedRotationDeviceKey(identity),
    exchange,
    limit,
  );
}

async function flushWithKey(
  scope: PlaybackReceiptScope,
  loadKey: () => Promise<DeviceKeyHandle | null>,
  exchange: SignedReceiptExchange,
  limit: number,
): Promise<{ attempted: number; removed: number }> {
  const bound = Object.freeze({ ...scope });
  return flushIndividualPlayback(
    bound,
    async (events) => {
      const key = await loadKey();
      if (!key) throw new Error("POP_SIGNED_IDENTITY_MISSING");
      const body = JSON.stringify(events);
      const encoded = new TextEncoder().encode(body);
      if (encoded.byteLength < 1 || encoded.byteLength > 1024 * 1024) {
        throw new Error("POP_SIGNED_BODY_INVALID");
      }
      const digest = hex(await crypto.subtle.digest("SHA-256", encoded));
      const issuedAtMs = Date.now();
      const transcript = new TextEncoder().encode(
        JSON.stringify([
          "TAD-POP-SIGNED-RECEIPT-V1",
          bound.deviceRowId,
          bound.generation,
          issuedAtMs,
          digest,
        ]),
      );
      const signature = await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        transcript,
      );
      if (
        signature.byteLength !== 64 ||
        key.publicKeySpki.byteLength !== 91 ||
        Date.now() < issuedAtMs ||
        Date.now() - issuedAtMs >= 60_000
      ) {
        throw new Error("POP_SIGNED_PROOF_INVALID");
      }
      return exchange(
        Object.freeze({
          deviceRowId: bound.deviceRowId,
          generation: bound.generation,
          issuedAtMs,
          publicKeySpki: base64url(key.publicKeySpki),
          signature: base64url(signature),
        }),
        body,
      );
    },
    limit,
  );
}
