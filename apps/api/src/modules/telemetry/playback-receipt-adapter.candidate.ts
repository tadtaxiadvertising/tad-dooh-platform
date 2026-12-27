import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";

// Unwired candidate: this context must come from a verified device credential,
// not from the request body. This class does not authenticate a caller.
export type VerifiedPlaybackScope = Readonly<{
  deviceRowId: string;
  generation: string;
  deviceId: string;
  driverId: string;
}>;

type PlaybackEvent = Readonly<{
  deviceRowId: string;
  generation: string;
  deviceId: string;
  eventId: string;
  videoId: string;
  eventType: "START" | "END" | "ERROR";
  occurredAtMs: number;
  lat: number | null;
  lng: number | null;
}>;

type StoredEvent = Omit<PlaybackEvent, "occurredAtMs"> & {
  occurredAtMs: bigint;
  driverId: string;
};

type Receipt = {
  status: "RECEIVED_NEW" | "RECEIVED_REPLAY";
  event: PlaybackEvent;
};

function invalid(): never {
  throw new BadRequestException("POP_RECEIPT_INVALID");
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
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

function generation(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9][0-9]{0,18}$/.test(value) &&
    BigInt(value) <= 9223372036854775807n &&
    BigInt(value).toString() === value
  );
}

function coordinate(value: unknown, max: number): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      value >= -max &&
      value <= max)
  );
}

function parse(
  scope: VerifiedPlaybackScope,
  value: unknown,
  now: number,
): PlaybackEvent {
  if (!record(value)) return invalid();
  const { eventId, videoId, eventType, occurredAtMs, lat, lng } = value;
  if (
    value.deviceRowId !== scope.deviceRowId ||
    value.generation !== scope.generation ||
    value.deviceId !== scope.deviceId ||
    !uuid(eventId) ||
    !identifier(videoId) ||
    (eventType !== "START" && eventType !== "END" && eventType !== "ERROR") ||
    typeof occurredAtMs !== "number" ||
    !Number.isSafeInteger(occurredAtMs) ||
    occurredAtMs < 0 ||
    occurredAtMs > 253402300799999 ||
    occurredAtMs > now + 60_000 ||
    !coordinate(lat, 90) ||
    !coordinate(lng, 180)
  ) {
    return invalid();
  }
  return {
    deviceRowId: scope.deviceRowId,
    generation: scope.generation,
    deviceId: scope.deviceId,
    eventId,
    videoId,
    eventType,
    occurredAtMs,
    lat,
    lng,
  };
}

function matches(
  stored: StoredEvent,
  sent: PlaybackEvent,
  scope: VerifiedPlaybackScope,
): boolean {
  return (
    stored.deviceRowId === sent.deviceRowId &&
    stored.generation === sent.generation &&
    stored.deviceId === sent.deviceId &&
    stored.driverId === scope.driverId &&
    stored.eventId === sent.eventId &&
    stored.videoId === sent.videoId &&
    stored.eventType === sent.eventType &&
    stored.occurredAtMs === BigInt(sent.occurredAtMs) &&
    stored.lat === sent.lat &&
    stored.lng === sent.lng
  );
}

export class PlaybackReceiptAdapterCandidate {
  constructor(private readonly prisma: Pick<PrismaClient, "$transaction">) {}

  async receive(
    scope: VerifiedPlaybackScope,
    input: unknown,
    credentialExpiresAtMs?: number,
  ) {
    const bound = { ...scope };
    if (
      !uuid(bound.deviceRowId) ||
      !generation(bound.generation) ||
      !identifier(bound.deviceId) ||
      !identifier(bound.driverId)
    ) {
      throw new ForbiddenException("POP_RECEIPT_AUTHORITY_CHANGED");
    }
    if (!Array.isArray(input) || input.length < 1 || input.length > 200) {
      return invalid();
    }
    const now = Date.now();
    const events = new Map<string, PlaybackEvent>();
    for (const item of input as unknown[]) {
      const event = parse(bound, item, now);
      if (events.has(event.eventId)) return invalid();
      events.set(event.eventId, event);
    }
    const ordered = [...events.keys()].sort();
    const write = async (tx: Prisma.TransactionClient): Promise<Receipt[]> => {
      // Match the existing device-first authority lock order.
      const devices = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM public.devices
        WHERE id = ${bound.deviceRowId}::uuid
          AND device_id = ${bound.deviceId}
          AND driver_id_text_217 = ${bound.driverId}
          AND status_enum_217 = 'OPERATIVO'
        FOR SHARE
      `;
      if (devices.length !== 1) {
        throw new ForbiddenException("POP_RECEIPT_AUTHORITY_CHANGED");
      }
      const authority = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT device_row_id AS id FROM public.device_credential_authority
        WHERE device_row_id = ${bound.deviceRowId}::uuid
          AND driver_id = ${bound.driverId}
          AND generation = ${BigInt(bound.generation)}::bigint
          AND revoked_at IS NULL
        FOR SHARE
      `;
      if (authority.length !== 1) {
        throw new ForbiddenException("POP_RECEIPT_AUTHORITY_CHANGED");
      }

      // For independently authenticated delivery, expiry is evaluated after
      // lock acquisition, before receipt admission. Not an outer-commit TTL.
      if (
        credentialExpiresAtMs !== undefined &&
        (!Number.isSafeInteger(credentialExpiresAtMs) ||
          credentialExpiresAtMs <= Date.now())
      ) {
        throw new ForbiddenException("POP_RECEIPT_AUTHORITY_CHANGED");
      }

      const values = ordered.map((id) => {
        const event = events.get(id);
        if (!event) throw new Error("POP_RECEIPT_INTERNAL");
        return Prisma.sql`(
          ${bound.deviceRowId}::uuid, ${event.eventId}::uuid,
          ${bound.driverId}, ${BigInt(bound.generation)}::bigint,
          ${bound.deviceId}, ${event.videoId}, ${event.eventType},
          ${BigInt(event.occurredAtMs)}::bigint,
          ${event.lat}::double precision, ${event.lng}::double precision
        )`;
      });
      const inserted = await tx.$queryRaw<Array<{ eventId: string }>>`
        INSERT INTO public.playback_event_receipts
          (device_row_id,event_id,driver_id,device_generation,
           device_id_snapshot,video_id,event_type,occurred_at_ms,lat,lng)
        VALUES ${Prisma.join(values)}
        ON CONFLICT (device_row_id,event_id) DO NOTHING
        RETURNING event_id AS "eventId"
      `;
      const newIds = new Set(inserted.map((row) => row.eventId));
      const keys = ordered.map((id) => Prisma.sql`${id}::uuid`);
      // Separate statement in READ COMMITTED sees committed concurrent winners.
      // Return persisted values rather than reflecting request fields.
      const rows = await tx.$queryRaw<StoredEvent[]>`
        SELECT device_row_id AS "deviceRowId", event_id AS "eventId",
          driver_id AS "driverId", device_generation::text AS generation,
          device_id_snapshot AS "deviceId", video_id AS "videoId",
          event_type AS "eventType", occurred_at_ms AS "occurredAtMs", lat, lng
        FROM public.playback_event_receipts
        WHERE device_row_id = ${bound.deviceRowId}::uuid
          AND event_id IN (${Prisma.join(keys)})
        ORDER BY event_id
      `;
      if (rows.length !== events.size) {
        throw new Error("POP_RECEIPT_READBACK_INCOMPLETE");
      }
      const result: Receipt[] = [];
      for (const row of rows) {
        const sent = events.get(row.eventId);
        if (!sent) throw new Error("POP_RECEIPT_READBACK_INVALID");
        // An existing conflicting UUID never receives a positive receipt.
        // An inserted mismatch is an invariant violation and rolls back.
        if (!matches(row, sent, bound)) {
          if (newIds.has(row.eventId)) {
            throw new Error("POP_RECEIPT_READBACK_INVALID");
          }
          continue;
        }
        result.push({
          status: newIds.has(row.eventId) ? "RECEIVED_NEW" : "RECEIVED_REPLAY",
          event: {
            deviceRowId: row.deviceRowId,
            generation: row.generation,
            deviceId: row.deviceId,
            eventId: row.eventId,
            videoId: row.videoId,
            eventType: row.eventType,
            occurredAtMs: Number(row.occurredAtMs),
            lat: row.lat,
            lng: row.lng,
          },
        });
      }
      return result;
    };
    const receipts = await this.prisma.$transaction(write, {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
    });
    // Only the resolved transaction promise authorizes returning this envelope.
    return { protocol: "TAD-POP-RECEIPT-V1" as const, receipts };
  }
}
