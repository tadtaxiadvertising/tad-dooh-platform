import type { CacheManager } from "./cache-manager";
import type { MediaAsset } from "./types";

/**
 * Prepare a new playlist without evicting the currently playable offline
 * videos until EVERY replacement asset is actually present in IndexedDB.
 *
 * CacheManager.cacheVideos() may only enqueue work to the video worker and
 * report optimistic counts. Therefore those counts are NOT a durability ACK.
 */
export async function prepareOfflinePlaylist(
  cache: Pick<CacheManager, "cacheVideos" | "hasMissingAssets">,
  assets: MediaAsset[],
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  if (assets.length === 0) return true;

  const result = await cache.cacheVideos(assets);
  if (signal?.aborted || result.failed > 0) return false;

  // Verify the durable local cache, not the asynchronous worker queue.
  if (await cache.hasMissingAssets(assets)) return false;
  return !signal?.aborted;
}

/** Preserve the previous files until the current session confirms playback. */
export async function activateOfflinePlaylist(
  cache: Pick<
    CacheManager,
    "cacheVideos" | "hasMissingAssets" | "evictStaleAssets"
  >,
  assets: MediaAsset[],
  signal: AbortSignal,
  publish: () => Promise<boolean>,
  confirm: () => void,
): Promise<boolean> {
  if (!(await prepareOfflinePlaylist(cache, assets, signal))) return false;
  if (signal.aborted || !(await publish()) || signal.aborted) return false;

  // Record the accepted hash before non-authoritative cache housekeeping.
  confirm();
  // Empty manifests clear playback, not the retained offline media.
  if (assets.length > 0 && !signal.aborted) {
    await cache.evictStaleAssets(assets, signal);
  }
  return !signal.aborted;
}
