const version = "07ef8e3f4fcd10e4de11a272e1e76520525542a4-50652781609-2", files = ["assets/index-D9O8a54p.js","assets/rolldown-runtime-BpQH8Ho1.js","assets/vendor-CsQVmST5.js","assets/index-BBAUZhl0.css","manifest.webmanifest","apple-touch-icon.png","favicon-32.png","favicon.svg","good-sm.png","icon-192.png","icon-512.png","logo-full.png","logo-wordmark.png","logo.png","icons/icon-arrow-right.svg","icons/icon-arrow-up-right.svg","icons/icon-calendar-reppy.svg","icons/icon-change.svg","icons/icon-chart.svg","icons/icon-checkmark.svg","icons/icon-chevron-left-reppy.svg","icons/icon-chevron-right-reppy.svg","icons/icon-circle.svg","icons/icon-close-reppy.svg","icons/icon-copy.svg","icons/icon-download.svg","icons/icon-dumbbell-reppy.svg","icons/icon-edit.svg","icons/icon-grid.svg","icons/icon-grip.svg","icons/icon-help.svg","icons/icon-history.svg","icons/icon-home-reppy.svg","icons/icon-list-bullet.svg","icons/icon-list-number.svg","icons/icon-minus.svg","icons/icon-moon-reppy.svg","icons/icon-more.svg","icons/icon-move-down.svg","icons/icon-move-up.svg","icons/icon-notes.svg","icons/icon-plus.svg","icons/icon-success.svg","icons/icon-sun-reppy.svg","icons/icon-trash.svg","icons/icon-user.svg","icons/icon-users-list.svg"];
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
