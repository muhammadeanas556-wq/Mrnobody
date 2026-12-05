/* MA Social CRM — service worker (prototype).
   Versioned cache: index.html registers this file as sw.js?v=N, where N is the
   icon/branding version from settings. A new N installs a new worker with a new
   cache name, and old caches are deleted on activate, so an updated logo or app
   icon is never served from a stale cache. */
const VERSION = new URL(self.location).searchParams.get('v') || '1';
const CACHE = 'macrm-shell-v' + VERSION;
const SHELL = ['/', '/index.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('macrm-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* /api/* (config, admin actions, manifest, icons) is never cached by the worker.
   Network first for the app page (always picks up new deploys), cache as offline fallback.
   Cross-origin requests (CDN libraries, fonts) go straight to the network. */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== self.location.origin || u.pathname.startsWith('/api/')) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('/index.html')))
  );
});
