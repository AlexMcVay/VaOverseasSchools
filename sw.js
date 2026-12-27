// Lets the site be installed and open without a connection.
// Always tries the network first, so visitors get the newest version when online.
const CACHE = "va-schools-3";
const START = ["./", "styles.css?v=6", "script.js?v=7", "data.json"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => Promise.allSettled(START.map(url => cache.add(url)))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => key.startsWith("va-schools-") && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith("http")) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      const host = new URL(request.url).hostname;
      if (response.ok && (host === location.hostname || host === "cdnjs.cloudflare.com")) cache.put(request, response.clone());
      return response;
    } catch (error) {
      const saved = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
      if (saved) return saved;
      throw error;
    }
  })());
});
