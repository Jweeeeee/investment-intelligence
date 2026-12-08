const CACHE = "investment-intelligence-v1";
const FILES = ["./", "index.html", "style.css", "app.js", "reports.json", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const key = new URL(request.url);
  key.hash = "";
  if (request.method !== "GET" || !FILES.some((name) => new URL(name, self.registration.scope).href === key.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(key.href, response.clone());
        return response;
      }
      return await cache.match(key.href) || response;
    } catch {
      return await cache.match(key.href) || Response.error();
    }
  })());
});
