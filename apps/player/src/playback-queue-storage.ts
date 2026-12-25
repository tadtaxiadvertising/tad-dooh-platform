import type { PlaybackEvent } from "./types";

type StoredPlaybackEvent = PlaybackEvent & { id?: string; queuedAt?: number };

// Versioned tuple keys avoid collisions between devices and event kinds.
// Existing records keep their original key; no IndexedDB schema upgrade.
function storedEventKey(event: StoredPlaybackEvent): string {
  return event.id ?? `${event.video_id}_${event.timestamp}`;
}

/** A PoP is not durably queued until the full IndexedDB transaction commits. */
export function persistPlaybackEvent(
  db: IDBDatabase,
  storeName: string,
  event: PlaybackEvent,
  deviceId: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error("PLAYBACK_QUEUE_WRITE_ABORTED"));
    tx.onerror = () =>
      reject(tx.error ?? new Error("PLAYBACK_QUEUE_WRITE_FAILED"));
    const boundDeviceId = deviceId || event.device_id;
    const id = `pop-v2:${JSON.stringify([
      boundDeviceId,
      event.video_id,
      event.timestamp,
      event.event_type,
      event.lat ?? null,
      event.lng ?? null,
    ])}`;
    tx.objectStore(storeName).put({
      ...event,
      id,
      device_id: boundDeviceId,
      queuedAt: Date.now(),
    });
  });
}

/**
 * Deletes only the exact records covered by a full server batch ACK.
 * The read+delete checks and all removals share one IndexedDB transaction:
 * commit is the only success receipt, and an overwritten unacknowledged PoP
 * must never be removed just because it reused the same IndexedDB key.
 */
export function removeAcknowledgedPlaybackEvents(
  db: IDBDatabase,
  storeName: string,
  events: StoredPlaybackEvent[],
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? new Error("PLAYBACK_QUEUE_ACK_ABORTED"));
    tx.onerror = () =>
      reject(tx.error ?? new Error("PLAYBACK_QUEUE_ACK_FAILED"));
    const store = tx.objectStore(storeName);
    for (const event of events) {
      const key = storedEventKey(event);
      const request = store.get(key);
      request.onsuccess = () => {
        const current = request.result as StoredPlaybackEvent | undefined;
        // Another tab may have already removed the acknowledged item.
        if (!current) return;

        const sent = event;
        if (
          current.device_id !== sent.device_id ||
          current.video_id !== sent.video_id ||
          current.timestamp !== sent.timestamp ||
          current.event_type !== sent.event_type ||
          current.lat !== sent.lat ||
          current.lng !== sent.lng ||
          current.queuedAt !== sent.queuedAt
        ) {
          // Avoid deleting an updated/reused key after network latency.
          // Abort rolls back other deletes in this batch too.
          tx.abort();
          return;
        }
        store.delete(key);
      };
    }
  });
}
