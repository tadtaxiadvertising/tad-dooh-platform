// apps/driver/public/service-worker.js
// VERSIÓN: v12-shelter — Cache LRU + Tamaño limitado
const CACHE_NAME = 'tad-driver-v12';
const NAVIGATION_SHELLS = new Set(['/', '/driver/dashboard']);

// SHELTER C-D1: Límites de caché para prevenir memory leaks en FullyKiosk
const MAX_CACHE_ITEMS = 50;          // Máximo 50 entradas en caché
const MAX_CACHEABLE_SIZE = 512000;   // 500KB — no cachear archivos mayores

// Archivos pre-cacheados en la instalación
const PRE_CACHE_URLS = [
  '/favicon.svg',
  '/icons/icon.svg',
  '/manifest.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(PRE_CACHE_URLS);
      // Optional shells must not poison install on redirect or outage.
      await Promise.all([...NAVIGATION_SHELLS].map(async (pathname) => {
        try {
          const request = new Request(new URL(pathname, self.location.origin), {
            credentials: 'same-origin',
            cache: 'no-store',
          });
          const response = await fetch(request);
          if (isReusableNavigation(request, response)) {
            await cache.put(request, response.clone());
          }
        } catch {
          // The first eligible online navigation can fill this shell.
        }
      }));
    })
  );
  // Toma control inmediamente sin esperar que el SW anterior expire
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      )
    )
  );
  // Controla todos los clientes abiertos inmediatamente
  self.clients.claim();
});

/**
 * SHELTER C-D1: Trim LRU — elimina las entradas más antiguas cuando se excede el límite.
 * CacheStorage no tiene orden de inserción, así que eliminamos las primeras keys (FIFO).
 */
async function trimCache(cacheName, maxItems) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    const excess = keys.length - maxItems;
    for (let i = 0; i < excess; i++) {
      await cache.delete(keys[i]);
    }
  }
}

// CacheStorage does not enforce HTTP cache directives automatically.
function isReusableNavigation(request, response) {
  const target = new URL(request.url);
  if (target.origin !== self.location.origin ||
      !NAVIGATION_SHELLS.has(target.pathname) || target.search) return false;
  if (!response || response.status !== 200 || response.redirected ||
      response.url !== target.href) return false;
  const cacheControl = response.headers.get('cache-control') || '';
  const vary = response.headers.get('vary') || '';
  if (/(?:^|,)\s*(?:no-store|private|no-cache)\b/i.test(cacheControl) ||
      /(?:^|,)\s*(?:cookie|authorization|\*)\s*(?:,|$)/i.test(vary)) return false;
  const type = response.headers.get('content-type') || '';
  return /^text\/html(?:;|$)/i.test(type);
}

function offlineResponse() {
  return new Response('Offline', {
    status: 503,
    statusText: 'Offline',
    headers: { 'Cache-Control': 'no-store' },
  });
}

async function navigate(request) {
  // Only a transport failure permits recovery of an exact known shell.
  let network;
  try {
    network = await fetch(request, { cache: 'no-store' });
  } catch {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (isReusableNavigation(request, cached)) return cached;
    } catch {
      // Storage failure is not a successful authentication.
    }
    return offlineResponse();
  }

  // HTTP responses are authoritative; cache failures cannot hide them.
  try {
    const cache = await caches.open(CACHE_NAME);
    if (isReusableNavigation(request, network)) {
      await cache.put(request, network.clone());
      await trimCache(CACHE_NAME, MAX_CACHE_ITEMS);
    } else if (network.redirected || network.type === 'opaqueredirect' ||
        [401, 403].includes(network.status) || network.status === 200) {
      await cache.delete(request);
    }
  } catch {
    // The network response remains usable.
  }
  return network;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== 'GET') {
    return;
  }

  // ── Pasar llamadas API y autenticación directamente a la red ──
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/backend-api/')) {
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(navigate(request));
    return;
  }

  const isDashboardAsset =
    url.pathname.startsWith('/_next/static/') ||
    ['script', 'style', 'image', 'font'].includes(request.destination);

  // ── Estrategia SWR para assets del dashboard ──
  if (isDashboardAsset) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);

      const networkPromise = fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse.ok && !networkResponse.redirected &&
              !/(?:^|,)\s*(?:no-store|private|no-cache)\b/i.test(networkResponse.headers.get('cache-control') || '')) {
            const size = parseInt(networkResponse.headers.get('content-length') || '0', 10);
            const canCacheBySize = !size || size <= MAX_CACHEABLE_SIZE;
            if (canCacheBySize) {
              await cache.put(request, networkResponse.clone());
              await trimCache(CACHE_NAME, MAX_CACHE_ITEMS);
            }
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }

      const network = await networkPromise;
      if (network) return network;

      return new Response('Offline', { status: 503, statusText: 'Offline' });
    })());
    return;
  }

  // ── Fallback por defecto: network-first ──
  event.respondWith(
    fetch(request).catch(async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      return new Response('Offline', { status: 503, statusText: 'Offline' });
    })
  );
});

// ── Background Sync: flush de telemetría cuando se recupera la red ──
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-tad-telemetry') {
    event.waitUntil(notifyClientsToFlush());
  }
});

// ── Push Notification: mostrar notificación CRITICAL cuando la app no está visible ──
self.addEventListener('push', (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    const priority = data.priority || 'INFO';
    const title = data.title || 'TAD Driver';
    const options = {
      body: data.description || data.body || '',
      icon: '/icons/icon.svg',
      tag: data.id || `tad-push-${Date.now()}`,
      requireInteraction: priority === 'CRITICAL',
      silent: priority !== 'CRITICAL',
      vibrate: priority === 'CRITICAL' ? [200, 100, 200] : [],
      data: { type: data.type || 'DRIVER_STATUS', payload: data.payload || {}, url: data.url || '/driver/dashboard' },
    };

    event.waitUntil(self.registration.showNotification(title, options));
  } catch {
    // Payload corrupto — mostrar notificación genérica
    event.waitUntil(
      self.registration.showNotification('TAD Driver', {
        body: 'Nueva alerta operativa.',
        icon: '/icons/icon.svg',
        tag: `tad-push-${Date.now()}`,
      })
    );
  }
});

// ── Notification Click: abrir la app y navegar a la URL indicada ──
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const urlToOpen = event.notification.data?.url || '/driver/dashboard';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      // Si ya hay un tab abierto, focus y navegar
      for (const client of clients) {
        if (client.url.includes('/driver/') && 'focus' in client) {
          return client.navigate(urlToOpen).then(() => client.focus());
        }
      }
      // Si no hay tabs, abrir nuevo
      return self.clients.openWindow(urlToOpen);
    })
  );
});

async function notifyClientsToFlush() {
  // Los Service Workers no acceden a localStorage directamente.
  // Le enviamos un mensaje a los tabs activos para que hagan el flush.
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    client.postMessage({ type: 'FLUSH_TELEMETRY' });
  }
}
