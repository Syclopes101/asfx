const CACHE_PREFIX = 'asfx-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v1.1.0-pwa`;
const SHELL_FILES = [
  '/index.html',
  '/billing.html',
  '/style.css',
  '/billing.css',
  '/app.js',
  '/billing.js',
  '/api-client.js',
  '/pwa-register.js',
  '/manifest.webmanifest',
  '/favicon.png',
  '/logo.png',
  '/logo-header.png',
  '/ASFX-Manual-Setup.pdf',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];
const SHELL_SET = new Set(SHELL_FILES);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  // API calls, account data, and writes always go to the network and are never cached.
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    const fallback = /^\/billing\/?$/.test(url.pathname) ? '/billing.html' : '/index.html';
    event.respondWith(fetch(request).then(async response => {
      if (response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(fallback, response.clone());
      }
      return response;
    }).catch(async () => (await caches.match(fallback)) || Response.error()));
    return;
  }

  if (!SHELL_SET.has(url.pathname)) return;
  event.respondWith(caches.match(url.pathname).then(async cached => {
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(url.pathname, response.clone());
    }
    return response;
  }));
});
