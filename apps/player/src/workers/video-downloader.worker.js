// ─── TAD DOOH Player — Video Downloader Web Worker ───
// Offloads video asset downloads off the main UI thread.
// Vite copies this to dist/ as a raw module worker (tsc is bypassed for .js).

import { legacyMediaCacheKey, mediaCacheKey, mediaChecksum } from '../media-cache-key.ts';

const DB_NAME = 'tad_player_download_queue';
const DB_VERSION = 1;
const STORE = 'tasks';
const VIDEO_CACHE_DB_NAME = 'tad_video_cache';
const VIDEO_CACHE_DB_VERSION = 1;
const VIDEO_CACHE_STORE = 'videos';

// Enforce the same per-asset cap as BUSINESS_RULES.MAX_VIDEO_SIZE_BYTES (55MB).
// Oversized media is aborted with an explicit status instead of silently
// filling the tablet's disk (audit finding A3).
const MAX_VIDEO_SIZE_BYTES = 57_671_680;

/** @type {IDBDatabase | null} */
let database = null;
/** @type {IDBDatabase | null} */
let videoCacheDatabase = null;
let desiredKeys = new Set();
let manifestGeneration = 0;
let activeDownload = null;
let downloadRequested = false;
let downloadRun = null;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** The player only considers a video offline-ready after this commit. */
function openVideoCacheDatabase() {
  if (videoCacheDatabase) return Promise.resolve(videoCacheDatabase);
  return new Promise(function (resolve, reject) {
    const request = indexedDB.open(VIDEO_CACHE_DB_NAME, VIDEO_CACHE_DB_VERSION);
    request.onupgradeneeded = function () {
      if (!request.result.objectStoreNames.contains(VIDEO_CACHE_STORE)) {
        request.result.createObjectStore(VIDEO_CACHE_STORE, { keyPath: 'url' });
      }
    };
    request.onsuccess = function () {
      videoCacheDatabase = request.result;
      resolve(videoCacheDatabase);
    };
    request.onerror = function () { reject(request.error); };
  });
}

/** Store the *blob*, not just a task status, using the player's existing DB. */
async function storeVideoBlob(task, blob, signal) {
  const db = await openVideoCacheDatabase();
  if (signal.aborted || !desiredKeys.has(task.id)) return false;
  await new Promise(function (resolve, reject) {
    const tx = db.transaction(VIDEO_CACHE_STORE, 'readwrite');
    tx.oncomplete = function () { resolve(); };
    tx.onabort = function () { reject(tx.error || new Error('VIDEO_CACHE_WRITE_ABORTED')); };
    tx.onerror = function () { reject(tx.error || new Error('VIDEO_CACHE_WRITE_FAILED')); };
    tx.objectStore(VIDEO_CACHE_STORE).put({
      url: mediaCacheKey(task),
      blob: blob,
      checksum: mediaChecksum(task),
      cachedAt: Date.now(),
      size: blob.size,
    });
  });
  return true;
}

/** Existing 'done' task rows from older worker builds may lack a video blob. */
async function hasStoredVideo(asset) {
  const db = await openVideoCacheDatabase();
  const matches = function (value) {
    const expected = mediaChecksum(asset);
    return Boolean(value && value.blob && value.blob.size > 0 &&
      value.blob.size <= MAX_VIDEO_SIZE_BYTES &&
      (value.checksum === expected ||
        (expected === 'no-checksum' && value.checksum === 'manual-upload')));
  };
  function read(key) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction(VIDEO_CACHE_STORE, 'readonly');
      const req = tx.objectStore(VIDEO_CACHE_STORE).get(key);
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }
  if (matches(await read(mediaCacheKey(asset)))) return true;
  const legacyKey = legacyMediaCacheKey(asset);
  return legacyKey !== null && matches(await read(legacyKey));
}


/**
 * @returns {Promise<IDBDatabase>}
 */
function openDatabase() {
  if (database) {
    return Promise.resolve(database);
  }

  return new Promise(function (resolve, reject) {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = function () {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = function () {
      database = request.result;
      resolve(database);
    };

    request.onerror = function () {
      reject(request.error);
    };
  });
}

/**
 * @returns {Promise<Array>}
 */
function allTasks() {
  return openDatabase().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const request = store.getAll();

      request.onsuccess = function () {
        resolve(request.result || []);
      };
      request.onerror = function () {
        reject(request.error);
      };
    });
  });
}

/** Replace only revision-aware task metadata; do not delete media blobs. */
async function reconcileTasks(tasks, keys, generation) {
  const db = await openDatabase();
  if (generation !== manifestGeneration) return false;
  return new Promise(function (resolve, reject) {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    let applied = false;
    tx.oncomplete = function () { resolve(applied); };
    tx.onabort = function () { reject(tx.error || new Error('VIDEO_TASK_RECONCILE_ABORTED')); };
    const request = store.getAll();
    request.onsuccess = function () {
      if (generation !== manifestGeneration) return;
      for (const old of request.result || []) {
        if (old.id === mediaCacheKey(old) && !keys.has(old.id)) {
          store.delete(old.id);
        }
      }
      for (const task of tasks) {
        // A running attempt still owns its task state.
        if (activeDownload && !activeDownload.retired && activeDownload.id === task.id) continue;
        store.put(task);
      }
      applied = true;
    };
  });
}

/**
 * @param {string} id
 * @param {string} status
 * @returns {Promise<Object|undefined>}
 */
function updateTaskStatus(id, status) {
  return openDatabase().then(function (db) {
    return new Promise(function (resolve, reject) {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      let updated;
      tx.oncomplete = function () { resolve(updated); };
      tx.onabort = function () { reject(tx.error || new Error('VIDEO_TASK_STATUS_ABORTED')); };
      tx.onerror = function () { reject(tx.error || new Error('VIDEO_TASK_STATUS_FAILED')); };
      const getReq = store.get(id);

      getReq.onsuccess = function () {
        const task = getReq.result;
        if (!task) return;
        updated = Object.assign({}, task, { status: status });
        store.put(updated);
      };
    });
  });
}

/**
 * @param {Object} data
 */
function postMessage(data) {
  self.postMessage(data);
}

/**
 * @param {Object} message
 */
async function handleSyncAssets(message) {
  const payload = message.payload || {};
  const candidateAssets = payload.assets;
  if (!Array.isArray(candidateAssets) || candidateAssets.some(function (asset) {
    return !asset || typeof asset.url !== 'string' || !asset.url ||
      typeof asset.filename !== 'string' || !asset.filename;
  })) {
    postMessage({
      type: 'ERROR', requestId: message.requestId, ok: false,
      message: 'Invalid SYNC_ASSETS payload',
    });
    return;
  }

  // A complete snapshot supersedes earlier download requests, including empty.
  const selected = new Map(candidateAssets.map(function (asset) {
    return [mediaCacheKey(asset), asset];
  }));
  const keys = new Set(selected.keys());
  const generation = ++manifestGeneration;
  desiredKeys = keys;
  if (activeDownload && !keys.has(activeDownload.id)) {
    activeDownload.retired = true;
    activeDownload.controller.abort();
  }

  const tasks = [];
  let enqueued = 0;
  let skipped = candidateAssets.length - selected.size;
  try {
    for (const [id, asset] of selected) {
      if (generation !== manifestGeneration) break;
      const ready = await hasStoredVideo(asset).catch(function () { return false; });
      tasks.push({
        id: id, deviceId: payload.deviceId || '', url: asset.url,
        filename: asset.filename, checksum: mediaChecksum(asset),
        version: asset.version, status: ready ? 'done' : 'pending',
        createdAt: Date.now(),
      });
      if (ready) skipped++;
      else enqueued++;
    }
    const applied = generation === manifestGeneration &&
      await reconcileTasks(tasks, keys, generation);
    if (!applied || generation !== manifestGeneration) {
      postMessage({ type: 'SYNC_ASSETS_RESULT', requestId: message.requestId,
        ok: true, superseded: true, tasks: [], enqueued: 0, skipped: 0 });
      return;
    }
    postMessage({ type: 'SYNC_ASSETS_RESULT', requestId: message.requestId,
      ok: true, tasks: tasks, enqueued: enqueued, skipped: skipped });
  } catch (_) {
    postMessage({ type: 'ERROR', requestId: message.requestId, ok: false,
      message: 'VIDEO_TASK_RECONCILE_FAILED' });
  }
}

async function downloadOne(task, requestId) {
  if (!desiredKeys.has(task.id)) return;
  const controller = new AbortController();
  const attempt = { id: task.id, controller: controller, retired: false };
  activeDownload = attempt;
  const signal = controller.signal;
  const current = function () {
    return !signal.aborted && desiredKeys.has(task.id);
  };
  const timer = setTimeout(function () { controller.abort(); }, DOWNLOAD_TIMEOUT_MS);
  try {
    if (await hasStoredVideo(task)) {
      if (current()) await updateTaskStatus(task.id, 'done');
      return;
    }
    if (!current()) return;
    const claimed = await updateTaskStatus(task.id, 'downloading');
    if (!claimed || !current()) return;
    postMessage({ type: 'PROGRESS', requestId: requestId,
      taskId: task.id, filename: task.filename, status: 'downloading' });

    const response = await fetch(task.url, { cache: 'no-store', signal: signal });
    if (!current()) return;
    if (!response.ok) throw new Error('VIDEO_HTTP_FAILED');
    const expectedSize = Number(response.headers.get('content-length') || 0);
    if (expectedSize > MAX_VIDEO_SIZE_BYTES) throw new Error('VIDEO_TOO_LARGE');
    const blob = await response.blob();
    if (!current()) return;
    if (blob.size === 0 || blob.size > MAX_VIDEO_SIZE_BYTES) {
      throw new Error('INVALID_VIDEO_SIZE');
    }
    const committed = await storeVideoBlob(task, blob, signal);
    if (committed && current()) await updateTaskStatus(task.id, 'done');
  } catch (_) {
    // A retired task may already be deleted; never recreate it on failure.
    if (!attempt.retired && desiredKeys.has(task.id)) {
      await updateTaskStatus(task.id, 'error');
    }
    console.warn('[video-downloader-worker] media download/cache failed');
  } finally {
    clearTimeout(timer);
    // Keep exclusivity through actual fetch/body/storage settlement.
    if (!attempt.retired && desiredKeys.has(task.id) && signal.aborted) {
      await updateTaskStatus(task.id, 'error').catch(function () {});
    }
    activeDownload = null;
  }
}

async function drainDownloads(requestId) {
  try {
    while (downloadRequested) {
      downloadRequested = false;
      const pending = (await allTasks()).filter(function (task) {
        return task.status === 'pending' && task.id === mediaCacheKey(task) &&
          desiredKeys.has(task.id);
      });
      for (const task of pending) {
        if (desiredKeys.has(task.id)) await downloadOne(task, requestId);
      }
    }
  } finally {
    downloadRun = null;
  }
}

/**
 * DOWNLOAD_ASSETS calls share a single sequential drain. A later wake-up
 * requests one more scan, not another simultaneous download loop.
 */
async function handleDownloadAssets(message) {
  const payload = message.payload || {};
  if (typeof payload.concurrency !== 'number' ||
      !Number.isFinite(payload.concurrency) || payload.concurrency < 1) {
    postMessage({ type: 'ERROR', requestId: message.requestId,
      ok: false, message: 'Invalid concurrency for DOWNLOAD_ASSETS' });
    return;
  }

  try {
    downloadRequested = true;
    if (!downloadRun) downloadRun = drainDownloads(message.requestId);
    await downloadRun;
    await handleGetStatus(message);
  } catch (_) {
    postMessage({ type: 'ERROR', requestId: message.requestId,
      ok: false, message: 'VIDEO_DOWNLOAD_FAILED' });
  }
}

/**
 * @param {Object} message
 */
async function handleGetStatus(message) {
  try {
    const tasks = (await allTasks()).filter(function (task) {
      return task.id === mediaCacheKey(task) && desiredKeys.has(task.id);
    });

    postMessage({
      type: 'DOWNLOAD_STATUS',
      requestId: message.requestId,
      ok: true,
      tasks: tasks,
      finished: tasks.filter(function (t) {
        return t.status === 'done';
      }).length,
      failed: tasks.filter(function (t) {
        return t.status === 'error';
      }).length,
    });
  } catch (error) {
    postMessage({
      type: 'ERROR',
      requestId: message.requestId,
      ok: false,
      message: 'VIDEO_TASK_STATUS_FAILED',
    });
  }
}

self.addEventListener('message', function (event) {
  const message = event.data;

  if (!message || !message.type) {
    return;
  }

  switch (message.type) {
    case 'SYNC_ASSETS':
      handleSyncAssets(message);
      break;
    case 'DOWNLOAD_ASSETS':
      handleDownloadAssets(message);
      break;
    case 'GET_STATUS':
      handleGetStatus(message);
      break;
    default:
      break;
  }
});