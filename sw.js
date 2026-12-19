const CACHE_NAME = "heimburg-kalender-v4";
const APP_SHELL = ["./", "./index.html", "./manifest.json", "./icon.svg", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];
self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.includes("/rest/") || url.pathname.includes("/auth/") || url.pathname.includes("/storage/") || url.pathname.includes("/functions/")) return;
  event.respondWith(fetch(request).then(response => {
    if (response.ok && (url.pathname.endsWith("/") || /\.(html|json|svg)$/.test(url.pathname))) {
      const copy = response.clone(); caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
    }
    return response;
  }).catch(() => caches.match(request).then(cached => cached || caches.match("./index.html"))));
});
self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) { data = { body: event.data?.text() || "" }; }
  event.waitUntil(self.registration.showNotification(data.title || "Heimburg | Veranstaltungskalender", {
    body: data.body || "Es gibt Neuigkeiten im Veranstaltungskalender.",
    icon: "./icon-192.png", badge: "./icon-192.png", data: { url: data.url || "./" }, tag: data.tag || (data.event_id ? "heimburg-event-" + data.event_id : undefined), renotify: true
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  let target = self.location.origin + self.registration.scope;\n  try { const candidate = new URL(event.notification.data?.url || "./", self.location.origin); if (candidate.origin === self.location.origin) target = candidate.href; } catch (_) {}
  event.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const client of list) if (client.url.startsWith(self.location.origin) && "focus" in client) { client.navigate(target); return client.focus(); }
    return clients.openWindow(target);
  }));
});