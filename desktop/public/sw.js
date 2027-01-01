const CACHE_NAME = "ideafactory-dj-public-v1.0.0";
const STATIC_ASSETS = [
  "/",
  "/css/style.css",
  "/css/live-beat-panel.css",
  "/css/video-deck.css",
  "/css/compact-studio.css",
  "/js/live-beat-panel.js",
  "/js/video-deck.js",
  "/js/video-next.js",
  "/js/compact-studio.js",
  "/js/audio-engine.js",
  "/js/slip-fx.js",
  "/js/vinyl-worklet.js",
  "/js/performance-pads.js",
  "/js/beat-machine.js",
  "/js/midi-engine.js",
  "/js/event-modes.js",
  "/js/console-hud.js",
  "/js/app.js",
  "/manifest.webmanifest",
  "/icons/icon.svg",
  "/icons/app-icon-128.png",
  "/icons/favicon-32.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

function isRuntimeMediaAsset(pathname) {
  return /^\/icons\/[^/]+\.(?:webp|png)$/i.test(pathname);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(STATIC_ASSETS.map((asset) => cache.add(asset))))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/ws")) {
    return;
  }

  if (isRuntimeMediaAsset(url.pathname)) {
    event.respondWith(
      caches.match(event.request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(event.request, { ignoreSearch: true }).then((hit) => {
          if (hit) return hit;
          if (event.request.mode === "navigate") {
            return caches.match("/", { ignoreSearch: true });
          }
          return undefined;
        })
      )
  );
});
