// Keeps the app working offline. Bump VERSION whenever any file below changes,
// otherwise installed copies keep the old one. Nothing you write is stored here.
const VERSION = 'matchbox-8';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest',
  'fonts/mystery-quest.woff2', 'fonts/delius.woff2', 'fonts/cherry-swash.woff2', 'fonts/averia-serif.woff2',
  'fonts/emilys-candy.woff2', 'fonts/life-savers.woff2', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Other apps share this web address, so only clear our own caches.
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('matchbox-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  if (new URL(e.request.url).origin !== location.origin) return;   // sync talks to GitHub directly
  e.respondWith(caches.open(VERSION)
    .then(c => c.match(e.request, { ignoreSearch: true }))
    .then(hit => hit || fetch(e.request)));
});
