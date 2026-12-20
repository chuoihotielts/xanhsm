const CACHE_NAME = "exact-xanhsm-v11";
const APP_SHELL = [
  "./",
  "./index.html",
  "./sim.html",
  "./styles.css",
  "./manifest.json",
  "./data/hcmc_alerts.json",
  "./data/hcmc_oneway.json",
  "./data/hcmc_ev_stations.json",
  "./js/alerts_engine.js",
  "./js/audio.js",
  "./js/gps_filter.js",
  "./js/voiceEngine.js",
  "./js/ws_client.js",
  "./js/hlp1_bridge.js",
  "./js/ev_stations.js",
  "./js/vietmap_api.js",
  "./js/routing.js",
  "./js/rte1_encoder.js",
  "./js/solar_theme.js",
  "./js/map_view.js",
  "./js/nav_engine.js",
  "./js/app.js",
  "./icons/exact-192.png",
  "./icons/exact-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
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
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.includes("/api/")) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
