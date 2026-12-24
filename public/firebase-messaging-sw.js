/* Firebase messaging service worker.
   The page registers this with the Firebase config in the query string, so no
   keys are hard-coded here. */
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

// A new version of this worker must take over right away: until it does, the old one
// keeps handling pushes (and an old one can't read newer message formats).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/*
 * Staff KOT's delay alarm (data.alarm = "1") is shown here, straight from the push: always, also while some page of
 * the site is on the screen (the server sends it only when the Staff KOT app itself is not open), and the server is
 * told whether the phone showed it (data.pid = that notification's own random id), so the app can say why an alarm
 * did not come.
 */
self.addEventListener("push", (event) => {
  let d = null;
  try {
    d = (event.data && event.data.json().data) || null;
  } catch (e) {}
  if (!d || d.alarm !== "1") return;
  const tell = (ok, err) =>
    d.pid
      ? fetch("/api/kot-ack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: d.pid, ok: ok, err: err || "" }),
        }).catch(() => {})
      : Promise.resolve();
  event.waitUntil(
    self.registration
      .showNotification(d.title || "CHECKIN", {
        body: d.body || "",
        icon: d.icon || "/icon-192.png",
        badge: "/badge-96.png", // monochrome mask: Android draws only its shape in the status bar
        tag: d.tag || undefined,
        renotify: !!d.tag, // sounds again when the same KOT is late a second time
        requireInteraction: true, // stays until tapped
        vibrate: [400, 150, 400, 150, 400],
        data: { url: d.url || "/kot" },
      })
      .then(
        () => tell(true),
        (e) => tell(false, (e && (e.name || e.message)) || "error")
      )
  );
});

const params = new URLSearchParams(self.location.search);
const config = {
  apiKey: params.get("apiKey"),
  authDomain: params.get("authDomain"),
  projectId: params.get("projectId"),
  messagingSenderId: params.get("messagingSenderId"),
  appId: params.get("appId"),
};

if (config.projectId) {
  firebase.initializeApp(config);
  const messaging = firebase.messaging();

  messaging.onBackgroundMessage((payload) => {
    const d = payload.data || {};
    if (d.alarm === "1") return; // Staff KOT's delay alarm: shown by the "push" listener above
    const title = d.title || (payload.notification && payload.notification.title) || "CHECKIN";
    const body = d.body || (payload.notification && payload.notification.body) || "";
    const url = d.url || (d.smsId ? "/sms?hl=" + encodeURIComponent(d.smsId) : "/sms");
    self.registration.showNotification(title, {
      body,
      icon: d.icon || "/icon-192.png",
      badge: "/badge-96.png", // monochrome mask: Android draws only its shape in the status bar
      tag: d.tag || (d.smsId ? "ck-sms-" + d.smsId : undefined),
      data: { url },
    });
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/sms";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      // Focus an already-open site tab and steer it to the SMS page, else open one.
      for (const client of list) {
        if (client.url.indexOf(self.location.origin) === 0 && "focus" in client) {
          if ("navigate" in client) { try { client.navigate(url); } catch (e) {} }
          return client.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});
