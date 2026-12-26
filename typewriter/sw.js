// Keeps the app working offline. Bump VERSION whenever any file below changes,
// otherwise installed copies keep the old one. Writing is never stored here.
const VERSION = 'typewriter-2';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest', 'fonts/courier-prime.woff2',
  'fonts/courier-prime-ext.woff2', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // The journal shares this web address, so only clear our own caches.
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('typewriter-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;
  e.respondWith(caches.open(VERSION)
    .then(c => c.match(e.request, { ignoreSearch: true }))
    .then(hit => hit || fetch(e.request)));
});
