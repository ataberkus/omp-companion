// Never cache dashboard HTML (it can contain a credential), API results or
// mutable scripts. The browser's HTTP cache already stores versioned modules.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.mode !== 'navigate' || url.origin !== self.location.origin || url.pathname !== '/') return;
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OMP Control Room</title><main style="font:1rem system-ui;max-width:28em;margin:10vh auto;padding:2em"><h1>Companion offline</h1><p>Check that your computer is running OMP Control Room and that this device is connected to the same network or tailnet.</p><a href="/">Try again</a></main></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data.json(); } catch {}
  const sessionId = typeof data.sessionId === 'string' ? data.sessionId : '';
  const body = {
    review: 'A session is ready for review.', question: 'A session needs an answer.',
    plan: 'A session needs plan approval.', error: 'A session stopped with an error.',
    test: 'Web push is working.'
  }[data.kind] || 'Open the dashboard for an update.';
  event.waitUntil(self.registration.showNotification('OMP Control Room', {
    body, tag: 'omp-' + sessionId, icon: '/app-icon.png', data: { sessionId }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = event.notification.data?.sessionId;
  const target = new URL(id ? '/#/s/' + encodeURIComponent(id) : '/', self.location.origin);
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = pages.find(page => new URL(page.url).pathname === '/');
    if (!app) return self.clients.openWindow(target.href);
    if (id) await app.navigate(target.href);
    return app.focus();
  })());
});
