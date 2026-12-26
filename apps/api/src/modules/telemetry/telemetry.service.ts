import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

/**
 * SRE v12.2.5 — TelemetryService with PoP Validation
 *
 * PROTOCOLO ANTI-OOM:
 * 1. GPS batches above TELEMETRY_GPS_BATCH_LIMIT (500) rejected before persistence
 * 2. Uses for-loop instead of .map() chains to avoid triple memory allocation
 * 3. Chunked inserts to prevent query string from exceeding PostgreSQL limits
 *
 * REVENUE SHIELD v12.2.5:
 * - deviceId validated against registered devices (OPERATIVO status)
 * - videoId validated against active campaigns
 * - Playback events marked as verified/unverified
 * - Rate limiting: max 60 playback events per minute per deviceId
 * - Deduplication: ON CONFLICT for duplicate playback events
 */
export const TELEMETRY_GPS_BATCH_LIMIT = 500;
const CHUNK_SIZE = 100;
export const PLAYBACK_MAX_BATCH_SIZE = 200;
const PLAYBACK_RATE_LIMIT = 60; // events per minute per device

@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  constructor(private readonly prisma: PrismaService) {}

  // --- Rate Limiting (DB-backed, persistent across restarts) ---
  // Uses `rate_limit_windows` table with atomic UPDATE for concurrency safety.

  private async getWindowStart(): Promise<Date> {
    // Align to UTC minute boundary for consistent windowing
    const now = new Date();
    const utc = now.toLocaleString("en-US", { timeZone: "UTC" });
    return new Date(utc);
  }

  private async pruneExpiredWindows() {
    const windowMs = 60_000; // Prune windows older than 1 minute
    const cutoff = new Date(Date.now() - windowMs);
    await this.prisma
      .$executeRaw`DELETE FROM rate_limit_windows WHERE window_start < ${cutoff}`;
  }

  async checkPlaybackRateLimit(
    deviceId: string,
    additionalCount = 1,
  ): Promise<boolean> {
    // A batch is charged by its event count, not by one request. Reject
    // invalid/oversized values before touching the database.
    if (
      !Number.isSafeInteger(additionalCount) ||
      additionalCount < 1 ||
      additionalCount > PLAYBACK_RATE_LIMIT
    ) {
      return false;
    }

    const now = await this.getWindowStart();
    const windowStart = new Date(now.getTime());
    windowStart.setMilliseconds(0);
    windowStart.setSeconds(0);

    // One atomic PostgreSQL UPSERT is needed: a SELECT then UPDATE permits
    // concurrent calls to both pass the limit. The conflict predicate is
    // evaluated under the row lock and returns no row if quota is exhausted.
    const accepted = await this.prisma.$queryRaw<Array<{ count: number }>>`
      INSERT INTO rate_limit_windows (id, device_id, window_start, count)
      VALUES (gen_random_uuid(), ${deviceId}, ${windowStart}, ${additionalCount})
      ON CONFLICT (device_id, window_start)
      DO UPDATE SET count = rate_limit_windows.count + EXCLUDED.count
      WHERE rate_limit_windows.count + EXCLUDED.count <= ${PLAYBACK_RATE_LIMIT}
      RETURNING count
    `;

    return accepted.length === 1;
  }

  // --- Device Validation ---
  async validateDevice(deviceId: string): Promise<boolean> {
    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: { status: true },
      });
      return device?.status === "OPERATIVO";
    } catch {
      this.logger.error(`Error validating device ${deviceId}`);
      return false;
    }
  }

  // --- Tablet Key Validation ---
  async validateTabletKey(
    deviceId: string,
    tabletKey: string,
  ): Promise<boolean> {
    try {
      const device = await this.prisma.device.findUnique({
        where: { deviceId },
        select: { authToken: true },
      });
      if (!device?.authToken) return false;
      return device.authToken === tabletKey;
    } catch {
      return false;
    }
  }

  // --- Video Validation ---
  async validateVideo(videoId: string): Promise<boolean> {
    try {
      const video = await this.prisma.video.findUnique({
        where: { id: videoId },
        select: { campaignId: true },
      });
      if (!video) return false;

      const campaign = await this.prisma.campaign.findUnique({
        where: { id: video.campaignId },
        select: { active: true, status: true },
      });

      return campaign?.active === true && campaign?.status === "ACTIVE";
    } catch {
      this.logger.error(`Error validating video ${videoId}`);
      return false;
    }
  }

  // --- GPS Batch Sync ---
  async sync(
    data: Array<{
      driverId: string;
      lng: number;
      lat: number;
      speed?: number;
      timestamp?: string | number | Date;
    }>,
  ): Promise<void> {
    if (!data || data.length === 0) return;
    if (data.length > TELEMETRY_GPS_BATCH_LIMIT) {
      // Never truncate offline telemetry while reporting success.
      // The caller must split the retained queue into smaller batches.
      throw new Error("TELEMETRY_BATCH_TOO_LARGE");
    }

    // geography can normalize out-of-range coordinates. Reject the complete
    // upload before any write instead of storing a different taxi location.
    if (
      data.some(
        (point) =>
          !point ||
          !Number.isFinite(point.lat) ||
          !Number.isFinite(point.lng) ||
          point.lat < -90 ||
          point.lat > 90 ||
          point.lng < -180 ||
          point.lng > 180,
      )
    ) {
      throw new BadRequestException("TELEMETRY_COORDINATES_INVALID");
    }

    try {
      // A later chunk can fail after earlier inserts. Keep the entire upload
      // atomic so the client can safely retry without a partial success.
      await this.prisma.$transaction(async (tx) => {
        for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
          const chunk = data.slice(offset, offset + CHUNK_SIZE);
          const values: string[] = [];
          const params: Array<string | number | Date> = [];

          for (let i = 0; i < chunk.length; i++) {
            const item = chunk[i];
            const base = i * 5;
            values.push(
              `(pg_catalog.gen_random_uuid(), $${base + 1}, extensions.ST_SetSRID(extensions.ST_MakePoint($${base + 2}, $${base + 3}), 4326)::extensions.geography, $${base + 4}, $${base + 5})`,
            );
            params.push(
              item.driverId,
              item.lng,
              item.lat,
              item.speed ?? 0,
              item.timestamp ? new Date(item.timestamp) : new Date(),
            );
          }

          await tx.$executeRawUnsafe(
            `INSERT INTO public.telemetry (id, driver_id_text_217, coords, speed, timestamp)
             VALUES ${values.join(", ")}
             ON CONFLICT (driver_id_text_217, date_trunc('second', timestamp)) DO NOTHING`,
            ...params,
          );
        }
      });

      this.logger.log(
        `✅ Batch sync completed: ${data.length} points committed in ${Math.ceil(data.length / CHUNK_SIZE)} chunks.`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to batch sync telemetry: ${message}`);
      throw err; // Must not return 201/"success" after an unknown DB outcome.
    }
  }

  // Recheck the current legacy authority under locks in the same
  // transaction as the canonical write. Never log the stored tablet key.
  private async lockPlaybackAuthority(
    tx: Prisma.TransactionClient,
    deviceId: string,
    tabletKey: string,
    videoIds: string[],
  ): Promise<void> {
    if (typeof tabletKey !== "string" || !tabletKey) {
      throw new ForbiddenException("PLAYBACK_AUTHORITY_CHANGED");
    }
    const devices = await tx.$queryRaw<Array<{ authToken: string | null }>>`
      SELECT auth_token AS "authToken"
      FROM public.devices
      WHERE device_id = ${deviceId} AND status_enum_217 = 'OPERATIVO'
      FOR SHARE
    `;
    if (devices.length !== 1 || devices[0].authToken !== tabletKey) {
      throw new ForbiddenException("PLAYBACK_AUTHORITY_CHANGED");
    }

    const uniqueIds = [...new Set(videoIds)].sort();
    const videos = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT v.id
      FROM public.videos v
      JOIN public.campaigns c ON c.id = v.campaign_id
      WHERE v.id IN (${Prisma.join(uniqueIds)})
        AND c.active = true AND c.status = 'ACTIVE'
      ORDER BY v.id
      FOR SHARE OF v, c
    `;
    if (videos.length !== uniqueIds.length) {
      throw new ForbiddenException("PLAYBACK_AUTHORITY_CHANGED");
    }
  }

  // --- Single Playback Event ---
  async recordPlayback(
    data: {
      deviceId: string;
      videoId: string;
      eventType: "START" | "END" | "ERROR";
      lat?: number;
      lng?: number;
      verified?: boolean;
      clientTimestamp?: string;
    },
    tabletKey: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockPlaybackAuthority(tx, data.deviceId, tabletKey, [
        data.videoId,
      ]);
      return this.writePlayback(tx, data);
    });
  }

  private async writePlayback(
    tx: Prisma.TransactionClient,
    data: Parameters<TelemetryService["recordPlayback"]>[0],
  ) {
    const eventType =
      data.eventType === "END" ? "play_confirm" : data.eventType;
    try {
      // Use raw SQL with ON CONFLICT for deduplication:
      // Same device + video + same-minute timestamp = duplicate
      const timestamp = data.clientTimestamp
        ? new Date(data.clientTimestamp)
        : new Date();
      // Persist authenticated playback completion in the canonical form
      // queried by finance, verified metrics and advertiser reports.
      const result = await tx.$executeRawUnsafe(
        `INSERT INTO playback_events (id, device_id, event_type, video_id, lat, lng, timestamp, is_simulated, verified)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5,
                 date_trunc('minute', $6::timestamp),
                 false, $7)
         ON CONFLICT (device_id, video_id, timestamp)
         DO UPDATE SET
           event_type = EXCLUDED.event_type,
           verified = EXCLUDED.verified
         WHERE EXCLUDED.event_type = 'play_confirm'
           AND (playback_events.event_type <> 'play_confirm'
             OR playback_events.verified = false)`,
        data.deviceId,
        eventType,
        data.videoId,
        data.lat ?? null,
        data.lng ?? null,
        timestamp,
        data.verified ?? false,
      );

      if (result === 0) {
        this.logger.warn(
          `⚠️ Duplicate playback rejected: device=${data.deviceId} video=${data.videoId}`,
        );
        return { success: true, duplicate: true };
      }

      return { success: true, verified: data.verified ?? false };
    } catch (err) {
      // An unknown SQL outcome must not trigger a second write with a
      // different timestamp or conflict policy. Retain the client event.
      this.logger.error("Canonical playback write failed.");
      throw err;
    }
  }

  // --- Bulk Playback Events ---
  async recordPlaybackBatch(
    events: Array<Parameters<TelemetryService["recordPlayback"]>[0]>,
    tabletKey: string,
  ): Promise<{ processed: number; rejected: number }> {
    // A partially persisted batch must never receive a success-shaped ACK.
    // Reject before any database call; callers can split and retry safely.
    if (!Array.isArray(events) || events.length === 0) {
      throw new BadRequestException("EMPTY_PAYLOAD");
    }
    if (events.length > PLAYBACK_MAX_BATCH_SIZE) {
      throw new BadRequestException("PLAYBACK_BATCH_TOO_LARGE");
    }

    const deviceId = events[0]?.deviceId;
    if (!deviceId || events.some((event) => event.deviceId !== deviceId)) {
      throw new BadRequestException("DEVICE_MISMATCH");
    }
    return this.prisma.$transaction(async (tx) => {
      await this.lockPlaybackAuthority(
        tx,
        deviceId,
        tabletKey,
        events.map((event) => event.videoId),
      );
      return this.writePlaybackBatch(tx, events);
    });
  }

  private async writePlaybackBatch(
    tx: Prisma.TransactionClient,
    events: Array<Parameters<TelemetryService["recordPlayback"]>[0]>,
  ): Promise<{ processed: number; rejected: number }> {
    // At most 200 events * 7 parameters. One bounded SQL statement is
    // atomic and avoids partial commits or duplicate writes on fallback.
    // Preserve the existing minute-slot billing policy; this is not an
    // individual event receipt or historical eligibility decision.
    const canonical = new Map<
      string,
      { event: (typeof events)[number]; timestamp: Date; eventType: string }
    >();
    const receivedAt = new Date();
    for (const event of events) {
      const timestamp = event.clientTimestamp
        ? new Date(event.clientTimestamp)
        : receivedAt;
      const eventType =
        event.eventType === "END" ? "play_confirm" : event.eventType;
      const minuteKey = JSON.stringify([
        event.deviceId,
        event.videoId,
        Math.floor(timestamp.getTime() / 60_000),
      ]);
      const previous = canonical.get(minuteKey);
      if (
        !previous ||
        (eventType === "play_confirm" && previous.eventType !== "play_confirm")
      ) {
        canonical.set(minuteKey, { event, timestamp, eventType });
      }
    }

    const values: string[] = [];
    const params: Array<string | number | Date | boolean | null> = [];
    // Consistent key order reduces conflicting lock acquisition across
    // overlapping batches. Do not change the canonical event selection.
    const ordered = [...canonical.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const [, { event, timestamp, eventType }] of ordered) {
      const base = params.length;
      values.push(
        `(gen_random_uuid(), $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, date_trunc('minute', $${base + 6}::timestamp), false, $${base + 7})`,
      );
      params.push(
        event.deviceId,
        eventType,
        event.videoId,
        event.lat ?? null,
        event.lng ?? null,
        timestamp,
        true,
      );
    }

    try {
      await tx.$executeRawUnsafe(
        `INSERT INTO playback_events (id, device_id, event_type, video_id, lat, lng, timestamp, is_simulated, verified)
         VALUES ${values.join(", ")}
         ON CONFLICT (device_id, video_id, timestamp)
         DO UPDATE SET
           event_type = EXCLUDED.event_type,
           verified = EXCLUDED.verified
         WHERE EXCLUDED.event_type = 'play_confirm'
           AND (playback_events.event_type <> 'play_confirm'
             OR playback_events.verified = false)`,
        ...params,
      );
    } catch (err) {
      this.logger.error("Canonical playback batch write failed.");
      throw err;
    }

    // Only a successful atomic canonical statement acknowledges the batch.
    // Already-present minute slots remain idempotent under the legacy policy.
    return { processed: events.length, rejected: 0 };
  }
}
