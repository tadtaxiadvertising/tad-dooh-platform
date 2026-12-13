/**
 * IndexedDB utility for the TAD Driver PWA.
 * Publish a connection only after the schema transaction commits.
 */

let dbInstance: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function openDatabase(version?: number): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request =
      version === undefined
        ? indexedDB.open("TADTelemetryDB")
        : indexedDB.open("TADTelemetryDB", version);
    let blocked = false;

    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction?.abort();
        return;
      }
      const db = request.result;
      if (!db.objectStoreNames.contains("telemetry")) {
        db.createObjectStore("telemetry", { keyPath: "ts" });
      }
    };

    request.onblocked = () => {
      blocked = true;
      reject(new Error("GPS_STORAGE_UPGRADE_BLOCKED"));
    };

    request.onerror = () => {
      reject(request.error ?? new Error("GPS_STORAGE_OPEN_FAILED"));
    };

    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      resolve(db);
    };
  });
}

export async function openDB(): Promise<IDBDatabase> {
  if (dbInstance) return dbInstance;
  if (opening) return opening;

  // Open the existing version rather than downgrading a previously upgraded DB.
  opening = openDatabase()
    .then(async (db) => {
      if (!db.objectStoreNames.contains("telemetry")) {
        const version = db.version + 1;
        db.close();
        db = await openDatabase(version);
      }
      if (!db.objectStoreNames.contains("telemetry")) {
        db.close();
        throw new Error("GPS_STORAGE_SCHEMA_MISSING");
      }

      dbInstance = db;
      db.onclose = () => {
        if (dbInstance === db) dbInstance = null;
      };
      db.onversionchange = () => {
        db.close();
        if (dbInstance === db) dbInstance = null;
      };
      return db;
    })
    .finally(() => {
      opening = null;
    });

  return opening;
}

export function closeDB(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
