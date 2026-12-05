// SPDX-License-Identifier: MPL-2.0
// Offline: the app's files cached on first visit and served from the cache; a new build (its own cache name) replaces
// them. Takes and backups live in IndexedDB, not here.
const CACHE = "loom-companion-__BUILD__";
const FILES = [
  "./", "index.html", "app.css", "manifest.webmanifest", "icon.svg",
  "js/app.js", "js/dsp.js", "js/fm1.js", "js/idb.js", "js/recorder.js", "js/capture-worklet.js", "js/waveform.js",
  "vendor/fm1-loom/app/web/samples/loom_samples.js", "vendor/fm1-loom/base/web/fm1ports.js", "vendor/factory.bin",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (ev) => {
  if (ev.request.method !== "GET" || new URL(ev.request.url).origin !== location.origin) return;
  // the network first (a new build shows up at once), the cache when offline
  ev.respondWith(fetch(ev.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(ev.request, copy)); }
    return r;
  }).catch(() => caches.match(ev.request, { ignoreSearch: true })));
});
