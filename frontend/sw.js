/* Kiosk service worker: caches the static app shell only. API / WebSocket traffic is never cached
   (patient data stays on the server; the backend is a different origin anyway). */
const CACHE = "opd-kiosk-v1";
const SHELL = ["./kiosk.html", "./css/app.css", "./css/kiosk.css", "./js/config.js", "./js/api.js", "./js/ui.js",
  "./js/ws_client.js", "./js/audio.js", "./js/pages/kiosk.js", "./icons/icon.svg", "./manifest.json"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  // network-first so a redeploy is picked up immediately; cache is the offline fallback
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && SHELL.some((p) => url.pathname.endsWith(p.slice(1)))) {
      const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(() => caches.match(e.request)));
});
