/** A request success is not a transaction commit. Resolve only on complete. */
export function commitCacheEntry(
  db: IDBDatabase,
  storeName: string,
  entry: unknown,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("CACHE_WRITE_ABORTED"));
    tx.onerror = () => reject(tx.error ?? new Error("CACHE_WRITE_FAILED"));
    tx.objectStore(storeName).put(entry);
  });
}
