const CACHE = 'my-radar-v11';
const ASSETS = ['/', '/index.html', '/styles.css', '/app.mjs', '/assistants.mjs', '/request-ui.mjs', '/engine.mjs', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', event => { event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('my-radar-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !ASSETS.includes(url.pathname)) return;
  event.respondWith(fetch(event.request).then(response => { if (response.ok) { const copy = response.clone(); event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request, copy))); } return response; }).catch(() => caches.match(event.request).then(hit => hit || (event.request.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});
// Pushes carry no payload; the worker asks the server what arrived, using the user's cookie.
self.addEventListener('push', event => {
  event.waitUntil(fetch('/api/inbox/latest', { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => null).then(note =>
    self.registration.showNotification(note?.title || 'My Radar', { body: note?.body || '비서가 새 자료를 준비했어요.', icon: '/icon.svg', badge: '/icon.svg', tag: 'my-radar', data: { url: note?.url || '/#feed' } })));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/#feed', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => list[0]
    ? list[0].focus().then(client => client.navigate(url)).catch(() => self.clients.openWindow(url))
    : self.clients.openWindow(url)));
});
