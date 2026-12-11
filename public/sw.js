// Minimal network-first Service Worker for PWA installability (Android WebAPK + iOS)
// Never serves stale /api responses so live odds & analysis always stay fresh.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  event.respondWith(fetch(req));
});
