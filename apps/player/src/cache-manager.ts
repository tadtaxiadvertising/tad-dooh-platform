// ─── TAD DOOH Player — CacheManager ───
// IndexedDB-based video blob caching for offline resilience.
// Falls back to Cache API then network when IndexedDB is unavailable.

import type { MediaAsset, CachedVideo } from "./types";
import env from "./config";
import { commitCacheEntry } from "./cache-transaction";
import { MediaSourceRegistry } from "./media-source-registry";

const DB_NAME = "tad_video_cache";
const DB_VERSION = 1;
const STORE_NAME = "videos";

export class CacheManager {
  private dbReady: Promise<IDBDatabase>;
  private readonly videoSources = new MediaSourceRegistry();

  constructor() {
    this.dbReady = this.openDB();
  }

  private async openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "url" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async getVideoSource(asset: MediaAsset): Promise<string> {
    return this.videoSources.acquire(await this.getVideoBlob(asset));
  }

  releaseVideoSource(source: string): void {
    this.videoSources.release(source);
  }

  private async getVideoBlob(asset: MediaAsset): Promise<Blob> {
    // 1. Check IndexedDB
    const cached = await this.getFromIndexedDB(asset.url);
    if (this.matchesCachedAsset(cached, asset)) return cached.blob;

    // An unversioned Cache API response cannot prove that its bytes belong
    // to the requested checksum. Do not re-label old bytes as a new version.
    // Keep the previous IndexedDB row until a replacement write commits.
    const expected = asset.checksum || asset.hashMd5;
    if (!expected || expected === "no-checksum") {
      try {
        const cache = await caches.open("tad-player-videos");
        const response = await cache.match(asset.url);
        if (response) {
          const blob = await response.blob();
          if (blob.size > 0 && blob.size <= env.MAX_VIDEO_SIZE_BYTES) {
            await this.saveToIndexedDB(asset, blob);
            return blob;
          }
        }
      } catch {
        // Cache API unavailable — proceed to network.
      }
    }

    // 3. Network fetch (online-only path)
    try {
      const response = await fetch(asset.url, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (blob.size > 0 && blob.size <= env.MAX_VIDEO_SIZE_BYTES) {
        await this.saveToIndexedDB(asset, blob);
        // Retain the legacy secondary fallback only for unversioned media.
        if (!expected || expected === "no-checksum") {
          try {
            const cache = await caches.open("tad-player-videos");
            await cache.put(asset.url, new Response(blob));
          } catch {
            /* non-critical */
          }
        }
        return blob;
      }
    } catch (err) {
      console.error("[CacheManager] Media fetch or cache write failed.");
      throw err;
    }

    throw new Error(`No video source available for ${asset.filename}`);
  }

  async cacheVideos(
    assets: MediaAsset[],
  ): Promise<{ cached: number; failed: number }> {
    if (
      typeof window !== "undefined" &&
      (window as unknown as Record<string, unknown>).__tadVideoWorker
    ) {
      const worker = (window as unknown as Record<string, Worker>)
        .__tadVideoWorker;
      worker.postMessage({
        type: "SYNC_ASSETS",
        requestId: `sync-${Date.now()}`,
        payload: {
          assets: assets.map((asset) => ({
            id: asset.id,
            url: asset.url,
            filename: asset.filename,
            checksum: asset.checksum || asset.hashMd5 || null,
            duration: asset.duration,
            campaignId: asset.campaignId,
          })),
        },
      });
      return { cached: assets.length, failed: 0 };
    }

    let cached = 0;
    let failed = 0;

    for (const asset of assets) {
      try {
        const existing = await this.getFromIndexedDB(asset.url);
        if (this.matchesCachedAsset(existing, asset)) {
          cached++;
          continue;
        }
        await this.getVideoBlob(asset);
        cached++;
      } catch {
        failed++;
      }
    }

    return { cached, failed };
  }

  private matchesCachedAsset(
    cached: CachedVideo | null,
    asset: MediaAsset,
  ): cached is CachedVideo {
    const expected = asset.checksum || asset.hashMd5;
    return Boolean(
      cached && cached.blob && cached.blob.size > 0 &&
      cached.blob.size <= env.MAX_VIDEO_SIZE_BYTES &&
      (!expected || cached.checksum === expected),
    );
  }

  async hasAssetAvailable(asset: MediaAsset): Promise<boolean> {
    const cached = await this.getFromIndexedDB(asset.url);
    return this.matchesCachedAsset(cached, asset);
  }

  async hasMissingAssets(assets: MediaAsset[]): Promise<boolean> {
    for (const asset of assets) {
      const cached = await this.getFromIndexedDB(asset.url);
      if (!this.matchesCachedAsset(cached, asset)) {
        return true;
      }
    }
    return false;
  }

  async evictStaleAssets(
    currentAssets: MediaAsset[],
    signal?: AbortSignal,
  ): Promise<number> {
    const db = await this.dbReady;
    if (signal?.aborted) return 0;
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const allKeys = await new Promise<string[]>((resolve, reject) => {
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(req.result as string[]);
      req.onerror = () => reject(req.error ?? new Error("CACHE_KEYS_FAILED"));
    });

    const currentUrls = new Set(currentAssets.map((a) => a.url));
    let evicted = 0;

    for (const key of allKeys) {
      if (signal?.aborted) break;
      if (!currentUrls.has(key) && (await this.evict(key, signal))) {
        evicted++;
      }
    }
    return evicted;
  }

  private async getFromIndexedDB(url: string): Promise<CachedVideo | null> {
    const db = await this.dbReady;
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(url);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  private async saveToIndexedDB(asset: MediaAsset, blob: Blob): Promise<void> {
    const db = await this.dbReady;
    const entry: CachedVideo = {
      url: asset.url,
      blob,
      checksum: asset.checksum || asset.hashMd5 || "no-checksum",
      cachedAt: Date.now(),
      size: blob.size,
    };
    await commitCacheEntry(db, STORE_NAME, entry);
  }

  private async evict(url: string, signal?: AbortSignal): Promise<boolean> {
    const db = await this.dbReady;
    if (signal?.aborted) return false;

    // Retain exclusive sync ownership until the deletion transaction settles.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("CACHE_DELETE_ABORTED"));
      tx.objectStore(STORE_NAME).delete(url);
    });

    // Storage eviction must not revoke a URL held by the media element.
    return true;
  }
}
