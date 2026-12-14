/* eslint-disable no-restricted-globals */
const OFFLINE_CACHE = "offline-v1";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(OFFLINE_CACHE)
      .then((cache) => cache.add(OFFLINE_URL))
      .catch((err) => console.error("Failed to cache the offline page", err))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .keys()
        // Only this worker's own older caches, never others on the origin.
        .then((keys) =>
          Promise.all(
            keys.filter((key) => key.startsWith("offline-") && key !== OFFLINE_CACHE).map((key) => caches.delete(key)),
          ),
        ),
      // Start page loads while the worker boots, instead of after.
      self.registration.navigationPreload?.enable(),
    ])
      .catch((err) => console.error("Service worker activation step failed", err))
      .then(() => self.clients.claim()),
  );
});

// Only page loads are touched, and only when the network fails: everything else
// goes straight to the server as before.
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        return preloaded || (await fetch(event.request));
      } catch (err) {
        console.error("Page load failed, showing the offline page", err);
        return (await caches.match(OFFLINE_URL)) || Response.error();
      }
    })(),
  );
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  try {
    const data = event.data.json();
    const options = {
      body: data.message || "",
      // The workspace's icon on its own domain (Atrium's elsewhere); the badge stays a plain mark.
      icon: "/app-icon?size=192",
      badge: "/icon.png",
      data: { link: data.link },
    };
    event.waitUntil(self.registration.showNotification(data.title || "Atrium", options));
  } catch {
    // Ignore malformed payloads
  }
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const link = event.notification.data?.link;
  const url = link ? new URL(link, self.location.origin).href : self.location.origin;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      // Focus existing tab if possible
      for (const client of clientList) {
        if (client.url === url && "focus" in client) {
          return client.focus();
        }
      }
      // Otherwise open a new tab
      return self.clients.openWindow(url);
    }),
  );
});
