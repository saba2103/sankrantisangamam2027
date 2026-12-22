// Service worker scoped strictly to /dashboard (v20261222b)
// Enables native 1-tap PWA installation + background Web Push notifications when residents tap "Yes, I've paid",
// and refreshes already-open PWA windows when a newly deployed service worker activates.
let needsClientReload = false;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    // Windows already controlled by an earlier SW version (empty on first-time install).
    let priorWins = [];
    try { priorWins = await self.clients.matchAll({ type: 'window' }); } catch (_) {}
    await self.clients.claim();
    if (priorWins.length) {
      needsClientReload = true;
      for (const w of priorWins) {
        if (w.url && w.url.includes('/dashboard') && 'navigate' in w) {
          try {
            await w.navigate(w.url);
            needsClientReload = false;
          } catch (_) {}
        }
      }
    }
  })());
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request));
});

self.addEventListener('push', e => {
  let d = {};
  if (e.data) {
    try { d = e.data.json() || {}; }
    catch (_) { d = { body: e.data.text() }; }
  }
  const title = d.title || '💰 Payment notification · SS27';
  const body = d.body || 'A resident tapped "Yes, I\'ve paid".';
  const tag = d.tag || ('pgl-paid-' + Date.now());
  const url = d.url || '/dashboard';

  e.waitUntil((async () => {
    // Tell any open /dashboard window right away so it refreshes & plays Ka-ching immediately
    try {
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of wins) {
        w.postMessage({ type: 'pgl-push', payload: d });
      }
    } catch (_) {}

    await self.registration.showNotification(title, {
      body,
      icon: '/assets/img/dashboard-icon-192.png',
      badge: '/assets/img/favicon-192.png',
      tag,
      renotify: true,
      vibrate: [120, 60, 180],
      data: { url, ref: d.ref || '' }
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const targetUrl = (e.notification.data && e.notification.data.url) || '/dashboard';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (w.url && w.url.includes('/dashboard') && 'focus' in w) {
        if (needsClientReload && 'navigate' in w) {
          needsClientReload = false;
          try { await w.navigate(w.url); } catch (_) {}
        } else {
          w.postMessage({ type: 'pgl-focus-refresh', ref: e.notification.data && e.notification.data.ref });
        }
        return w.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
  })());
});
