// The build supplies version and files. Only public, release-specific assets
// enter this cache. OAuth callbacks, API traffic and release.json bypass it.
const scope = self.registration.scope;
const prefix = 'reppy-shell:' + scope + ':';
const cacheName = prefix + version;
const assets = new Set(files.map(path => new URL(path, scope).href));
const index = new URL('index.html', scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([index, ...assets].map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const documentUrl = request.url.split('#', 1)[0];
  if (request.mode === 'navigate' && (documentUrl === scope || documentUrl === index)) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, { cache: 'no-cache' });
        if (response.status < 500) return response;
        return (await caches.match(index, { cacheName })) ?? response;
      } catch (error) {
        const fallback = await caches.match(index, { cacheName });
        if (!fallback) throw error;
        return fallback;
      }
    })());
  } else if (assets.has(request.url)) {
    // Match the exact public URL used at install. Module requests may add an
    // Origin header, while the precache fetch had none (Vary: Origin).
    event.respondWith(caches.match(request.url, { cacheName }).then(response => response ?? fetch(request)));
  }
});
