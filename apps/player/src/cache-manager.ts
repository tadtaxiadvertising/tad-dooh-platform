// ─── TAD DOOH Player — CacheManager ───
// IndexedDB-based video blob caching for offline resilience.
// Falls back to Cache API then network when IndexedDB is unavailable.

import type { MediaAsset, CachedVideo } from "./types";
import env from "./config";
import { commitCacheEntry } from "./cache-transaction";

const DB_NAME = "tad_video_cache";
const DB_VERSION = 1;
const STORE_NAME = "videos";

export class CacheManager {
  private dbReady: Promise<IDBDatabase>;
  // Fix #6: Track active blob URLs to revoke them when assets are evicted.
  // Without this, blob URLs created via URL.createObjectURL() leak memory
  // across multiple sync cycles. The browser keeps the underlying blob alive
  // until either the URL is revoked or the document is unloaded.
  private activeObjectUrls = new Map<string, string>();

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
    // 1. Check IndexedDB
    const cached = await this.getFromIndexedDB(asset.url);
    if (cached) {
      if (asset.checksum && cached.checksum !== asset.checksum) {
        // Integrity mismatch — evict stale entry
        await this.evict(asset.url);
      } else {
        return this.trackBlobUrl(asset.url, cached.blob);
      }
    }

    // 2. Check Cache API (browser cache)
    try {
      const cache = await caches.open("tad-player-videos");
      const response = await cache.match(asset.url);
      if (response) {
        const blob = await response.blob();
        if (blob.size <= env.MAX_VIDEO_SIZE_BYTES) {
          await this.saveToIndexedDB(asset, blob);
          return this.trackBlobUrl(asset.url, blob);
        }
      }
    } catch {
      // Cache API unavailable — proceed to network
    }

    // 3. Network fetch (online-only path)
    try {
      const response = await fetch(asset.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (blob.size <= env.MAX_VIDEO_SIZE_BYTES) {
        await this.saveToIndexedDB(asset, blob);
        // Also store in Cache API for dual-layer resilience
        try {
          const cache = await caches.open("tad-player-videos");
          await cache.put(asset.url, new Response(blob));
        } catch {
          /* non-critical */
        }
        return this.trackBlobUrl(asset.url, blob);
      }
    } catch (err) {
      console.error(
        `[CacheManager] Network fetch failed for ${asset.filename}:`,
        err,
      );
      throw err;
    }

    throw new Error(`No video source available for ${asset.filename}`);
  }

  // Fix #6: Register a new blob URL while revoking any prior URL for the
  // same asset key — prevents memory leaks across sync cycles.
  private trackBlobUrl(key: string, blob: Blob): string {
    const existing = this.activeObjectUrls.get(key);
    if (existing) URL.revokeObjectURL(existing);
    const objectUrl = URL.createObjectURL(blob);
    this.activeObjectUrls.set(key, objectUrl);
    return objectUrl;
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
            checksum: asset.checksum ?? null,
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
        if (existing && existing.checksum === asset.checksum) {
          cached++;
          continue;
        }
        await this.getVideoSource(asset);
        cached++;
      } catch {
        failed++;
      }
    }

    return { cached, failed };
  }

  async hasAssetAvailable(asset: MediaAsset): Promise<boolean> {
    const cached = await this.getFromIndexedDB(asset.url);
    if (!cached) return false;
    if (asset.checksum && cached.checksum !== asset.checksum) return false;
    return true;
  }

  async hasMissingAssets(assets: MediaAsset[]): Promise<boolean> {
    for (const asset of assets) {
      const cached = await this.getFromIndexedDB(asset.url);
      if (!cached || (asset.checksum && cached.checksum !== asset.checksum)) {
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
    const activeUrl = this.activeObjectUrls.get(url);

    // Retain exclusive sync ownership until the deletion transaction settles.
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("CACHE_DELETE_ABORTED"));
      tx.objectStore(STORE_NAME).delete(url);
    });

    // A concurrent source acquisition may have installed a different URL.
    if (activeUrl && this.activeObjectUrls.get(url) === activeUrl) {
      URL.revokeObjectURL(activeUrl);
      this.activeObjectUrls.delete(url);
    }
    return true;
  }
}
