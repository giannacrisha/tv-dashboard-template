// Shows the nightly log nudges (src/push.js). Nothing else: no caching, no offline copy.
self.addEventListener("push", (e) => {
  const d = e.data ? e.data.json() : {};
  e.waitUntil(self.registration.showNotification(d.title || "moon log", {
    body: d.body || "",
    tag: d.tag || "moon-log",
    icon: "/icons/moon-192.png",
    badge: "/icons/moon-badge.png",
    data: { url: d.url || "/" },
  }));
});

// Tapping it opens the log. An open window already on that page gets focus instead.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data.url;
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const open = list.find((c) => c.url === url);
    return open ? open.focus() : clients.openWindow(url);
  }));
});
