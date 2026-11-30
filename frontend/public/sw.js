/* Kiosk service worker: caches the static app shell only. API / WebSocket traffic is never cached
   (patient data stays on the server). */
const CACHE = "opd-kiosk-v5";
// Paths are relative to this file so the same worker works at "/" and under a Pages base like "/Vaani-desk/".
const BASE = new URL("./", self.location).pathname;
const SHELL = ["kiosk", "js/config.js", "icons/icon.svg", "manifest.json"].map((p) => BASE + p);

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/api/")) return;
  const isStaticAsset =
    SHELL.includes(url.pathname) ||
    url.pathname.startsWith(BASE + "js/") ||
    url.pathname.startsWith(BASE + "css/");
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && isStaticAsset) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
