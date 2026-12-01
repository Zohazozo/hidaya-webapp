/* Cache only the app shell. User, listing, and message data always come from the server. */
const CACHE_NAME = "hidaya-shell-v1";
const SHELL_FILES = [
  "/",
  "/static/css/app.css",
  "/static/js/app.js",
  "/static/icons/hidaya.svg",
  "/manifest.webmanifest"
];

self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(CACHE_NAME).then(function (cache) {
    return cache.addAll(SHELL_FILES);
  }).then(function () {
    return self.skipWaiting();
  }));
});

self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) {
      return key !== CACHE_NAME;
    }).map(function (key) {
      return caches.delete(key);
    }));
  }).then(function () {
    return self.clients.claim();
  }));
});

self.addEventListener("fetch", function (event) {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(function () {
      return caches.match("/");
    }));
  } else if (SHELL_FILES.includes(url.pathname)) {
    event.respondWith(caches.match(event.request).then(function (cached) {
      return cached || fetch(event.request);
    }));
  }
});
