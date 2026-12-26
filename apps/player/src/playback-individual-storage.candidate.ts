// Unwired candidate. The legacy aggregate-ACK queue must never see these rows.
const dbName = "tad_pop_individual_candidate_v1";
const storeName = "events";
const scopeIndex = "deviceGeneration";

export type PlaybackReceiptScope = Readonly<{
  deviceRowId: string;
  generation: string;
  deviceId: string;
}>;

type PlaybackCapture = Readonly<{
  videoId: string;
  eventType: "START" | "END" | "ERROR";
  occurredAtMs: number;
  lat?: number | null;
  lng?: number | null;
}>;

export type IndividualPlaybackEvent = PlaybackReceiptScope &
  Readonly<{
    eventId: string;
    videoId: string;
    eventType: PlaybackCapture["eventType"];
    occurredAtMs: number;
    lat: number | null;
    lng: number | null;
  }>;

function uuid(value: string): boolean {
  return (
    typeof value === "string" &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

function identifier(value: string): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value
  );
}

function validScope(scope: PlaybackReceiptScope): boolean {
  return (
    uuid(scope.deviceRowId) &&
    identifier(scope.deviceId) &&
    typeof scope.generation === "string" &&
    /^[1-9][0-9]{0,18}$/.test(scope.generation) &&
    BigInt(scope.generation) <= 9223372036854775807n &&
    BigInt(scope.generation).toString() === scope.generation
  );
}

function coordinate(value: number | null, max: number): boolean {
  return (
    value === null || (Number.isFinite(value) && value >= -max && value <= max)
  );
}

function valid(event: IndividualPlaybackEvent): boolean {
  return (
    validScope(event) &&
    uuid(event.eventId) &&
    identifier(event.videoId) &&
    ["START", "END", "ERROR"].includes(event.eventType) &&
    Number.isSafeInteger(event.occurredAtMs) &&
    event.occurredAtMs >= 0 &&
    event.occurredAtMs <= 253402300799999 &&
    coordinate(event.lat, 90) &&
    coordinate(event.lng, 180)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function same(a: IndividualPlaybackEvent, b: unknown): boolean {
  if (!isRecord(b)) return false;
  return (
    a.deviceRowId === b.deviceRowId &&
    a.generation === b.generation &&
    a.deviceId === b.deviceId &&
    a.eventId === b.eventId &&
    a.videoId === b.videoId &&
    a.eventType === b.eventType &&
    a.occurredAtMs === b.occurredAtMs &&
    a.lat === b.lat &&
    a.lng === b.lng
  );
}

/** Allocate once at capture, not at delivery. Keep this object on write retry. */
export function prepareIndividualPlayback(
  scope: PlaybackReceiptScope,
  capture: PlaybackCapture,
): IndividualPlaybackEvent {
  const event = Object.freeze({
    deviceRowId: scope.deviceRowId,
    generation: scope.generation,
    deviceId: scope.deviceId,
    eventId: crypto.randomUUID(),
    videoId: capture.videoId,
    eventType: capture.eventType,
    occurredAtMs: capture.occurredAtMs,
    lat: capture.lat ?? null,
    lng: capture.lng ?? null,
  });
  if (!valid(event)) throw new Error("POP_INDIVIDUAL_INVALID");
  return event;
}

function openQueue(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, {
        keyPath: ["deviceRowId", "eventId"],
      });
      store.createIndex(scopeIndex, ["deviceRowId", "generation"]);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("POP_INDIVIDUAL_STORAGE_BLOCKED"));
    };
    request.onerror = () => reject(new Error("POP_INDIVIDUAL_OPEN_FAILED"));
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

/** Same ID and payload can retry, but can never overwrite a different event. */
export async function persistIndividualPlayback(
  event: IndividualPlaybackEvent,
): Promise<void> {
  // Snapshot the allowlisted primitives before awaiting the database.
  const stored = {
    deviceRowId: event.deviceRowId,
    generation: event.generation,
    deviceId: event.deviceId,
    eventId: event.eventId,
    videoId: event.videoId,
    eventType: event.eventType,
    occurredAtMs: event.occurredAtMs,
    lat: event.lat,
    lng: event.lng,
  };
  if (!valid(stored)) throw new Error("POP_INDIVIDUAL_INVALID");
  const db = await openQueue();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      let conflict = false;
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(
          new Error(
            conflict
              ? "POP_INDIVIDUAL_CONFLICT"
              : "POP_INDIVIDUAL_WRITE_FAILED",
          ),
        );
      tx.onerror = () => reject(new Error("POP_INDIVIDUAL_WRITE_FAILED"));
      const store = tx.objectStore(storeName);
      const request = store.get([stored.deviceRowId, stored.eventId]);
      request.onsuccess = () => {
        const existing = request.result as IndividualPlaybackEvent | undefined;
        if (existing === undefined) {
          store.add(stored);
        } else if (!same(stored, existing)) {
          conflict = true;
          tx.abort();
        }
      };
    });
  } finally {
    db.close();
  }
}

/** Read only the requested authority generation; do not rebind old events. */
export async function readIndividualPlayback(
  scope: PlaybackReceiptScope,
  limit: number,
): Promise<IndividualPlaybackEvent[]> {
  const bound = { ...scope };
  if (
    !validScope(bound) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 200
  ) {
    throw new Error("POP_INDIVIDUAL_READ_INVALID");
  }
  const db = await openQueue();
  try {
    const rows = await new Promise<IndividualPlaybackEvent[]>(
      (resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const request = tx
          .objectStore(storeName)
          .index(scopeIndex)
          .getAll(
            IDBKeyRange.only([bound.deviceRowId, bound.generation]),
            limit,
          );
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(new Error("POP_INDIVIDUAL_READ_FAILED"));
        tx.onerror = () => reject(new Error("POP_INDIVIDUAL_READ_FAILED"));
      },
    );
    if (
      !Array.isArray(rows) ||
      rows.some(
        (row) =>
          !valid(row) ||
          row.deviceRowId !== bound.deviceRowId ||
          row.generation !== bound.generation ||
          row.deviceId !== bound.deviceId,
      )
    ) {
      throw new Error("POP_INDIVIDUAL_STORED_INVALID");
    }
    return rows.map((row) => Object.freeze(row));
  } finally {
    db.close();
  }
}
export const INDIVIDUAL_RECEIPT_PROTOCOL = "TAD-POP-RECEIPT-V1";

/**
 * Candidate cleanup only. The caller must obtain response from an authenticated
 * successful HTTP exchange with the durable receipt writer, after server commit.
 * Exact echo validation alone is not authentication or proof of commit.
 * Missing receipts retain their events; any malformed or conflicting receipt
 * invalidates the entire response before any local deletion.
 */
export async function acknowledgeIndividualPlayback(
  scope: PlaybackReceiptScope,
  sent: readonly IndividualPlaybackEvent[],
  response: unknown,
): Promise<number> {
  const bound = { ...scope };
  if (
    !validScope(bound) ||
    !Array.isArray(sent) ||
    sent.length < 1 ||
    sent.length > 200
  ) {
    throw new Error("POP_INDIVIDUAL_ACK_INVALID");
  }
  const expected = new Map<string, IndividualPlaybackEvent>();
  for (const original of sent) {
    const event = { ...original };
    if (
      !valid(event) ||
      event.deviceRowId !== bound.deviceRowId ||
      event.generation !== bound.generation ||
      event.deviceId !== bound.deviceId ||
      expected.has(event.eventId)
    ) {
      throw new Error("POP_INDIVIDUAL_ACK_INVALID");
    }
    expected.set(event.eventId, event);
  }
  if (
    !isRecord(response) ||
    response.protocol !== INDIVIDUAL_RECEIPT_PROTOCOL ||
    !Array.isArray(response.receipts) ||
    response.receipts.length > expected.size
  ) {
    throw new Error("POP_INDIVIDUAL_ACK_INVALID");
  }

  // Only local snapshots, not untrusted server objects, reach IndexedDB.
  const accepted = new Map<string, IndividualPlaybackEvent>();
  for (const receipt of response.receipts as unknown[]) {
    if (
      !isRecord(receipt) ||
      (receipt.status !== "RECEIVED_NEW" &&
        receipt.status !== "RECEIVED_REPLAY") ||
      !isRecord(receipt.event) ||
      typeof receipt.event.eventId !== "string"
    ) {
      throw new Error("POP_INDIVIDUAL_ACK_INVALID");
    }
    const eventId = receipt.event.eventId;
    const event = expected.get(eventId);
    if (!event || accepted.has(eventId) || !same(event, receipt.event)) {
      throw new Error("POP_INDIVIDUAL_ACK_INVALID");
    }
    accepted.set(eventId, event);
  }
  if (accepted.size === 0) return 0;

  const db = await openQueue();
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      let removed = 0;
      let conflict = false;
      tx.oncomplete = () => resolve(removed);
      tx.onabort = () =>
        reject(
          new Error(
            conflict
              ? "POP_INDIVIDUAL_ACK_CONFLICT"
              : "POP_INDIVIDUAL_ACK_WRITE_FAILED",
          ),
        );
      // Pending requests can emit errors during an explicit abort, before
      // onabort. Let the default error action abort the transaction; settle
      // only on its terminal event so a conflict cannot be masked.

      for (const event of accepted.values()) {
        const key = [event.deviceRowId, event.eventId];
        const request = store.get(key);
        request.onsuccess = () => {
          // Another tab may already have removed this exact committed event.
          if (request.result === undefined) return;
          if (!same(event, request.result)) {
            conflict = true;
            tx.abort();
            return;
          }
          const deletion = store.delete(key);
          deletion.onsuccess = () => {
            removed++;
          };
        };
      }
    });
  } finally {
    db.close();
  }
}
// No aggregate ACK, HTTP transport, production capture or legacy migration.
