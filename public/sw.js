// Network-first for the app shell so updates land immediately; cached copy only when the Mac is unreachable.
const CACHE = 'roomies-v10';
const SHELL = ['/', '/style.css', '/form.css', '/desktop.css', '/games.css', '/scorer.css', '/history.css', '/notify.css', '/rules.css', '/shop.css', '/meals.css', '/zelle.css', '/chores.css', '/app.js', '/game-library.js', '/games.js', '/history.js', '/meals.js', '/chores.js', '/vendor/basecoat.css', '/vendor/qrcode.min.js', '/manifest.webmanifest', '/icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/receipts/')) return;
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
