/// <reference lib="webworker" />
import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

const SHARE_CACHE_NAME = 'billsafe-share-target-v1';

/**
 * Intercepts Android TWA / PWA Web Share Target POST requests (/share-target),
 * stores shared image/* or application/pdf files in CacheStorage, and redirects
 * to /?share-target=1 so the client intake flow can consume them offline.
 */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname === '/share-target' && event.request.method === 'POST') {
    event.respondWith(
      (async () => {
        try {
          const formData = await event.request.formData();
          const files = formData.getAll('media').filter((entry): entry is File => entry instanceof File);
          const title = String(formData.get('title') || '');
          const text = String(formData.get('text') || '');
          const sharedUrl = String(formData.get('url') || '');

          const cache = await caches.open(SHARE_CACHE_NAME);
          const keys = await cache.keys();
          await Promise.all(keys.map((k) => cache.delete(k)));

          const manifest: Array<{ cacheKey: string; name: string; type: string; size: number }> = [];
          for (let i = 0; i < files.length; i += 1) {
            const file = files[i];
            const cacheKey = `/__shared-media/${i}-${encodeURIComponent(file.name || 'attachment')}`;
            await cache.put(
              cacheKey,
              new Response(file, {
                headers: {
                  'Content-Type': file.type || 'application/octet-stream',
                },
              }),
            );
            manifest.push({
              cacheKey,
              name: file.name || `shared-${i}`,
              type: file.type || 'application/octet-stream',
              size: file.size,
            });
          }

          await cache.put(
            '/__shared-meta',
            new Response(
              JSON.stringify({
                title,
                text,
                url: sharedUrl,
                files: manifest,
                receivedAt: new Date().toISOString(),
              }),
              { headers: { 'Content-Type': 'application/json' } },
            ),
          );

          return Response.redirect('/?share-target=1', 303);
        } catch {
          return Response.redirect('/?share-error=1', 303);
        }
      })(),
    );
  }
});
