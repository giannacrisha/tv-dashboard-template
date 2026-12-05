// Moon log nudges: a one-time popup on the phone that turns on web push (src/push.js sends them).
// It opens by itself until nudges are on. "Not now" waits two weeks before asking again.
const nudge = { state: "loading", key: "", reg: null, asked: false };
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const LATER_MS = 14 * 864e5;

async function nudgeInit() {
  try {
    let sub = null;
    if (canPush) {
      nudge.reg = await navigator.serviceWorker.register("/sw.js");
      sub = await nudge.reg.pushManager.getSubscription();
    }
    const s = await getJson("/api/push/status" + (sub ? "?endpoint=" + encodeURIComponent(sub.endpoint) : ""));
    nudge.key = s.publicKey;
    nudge.state = !s.enabled ? "hidden"
      : !canPush ? (isIOS && !standalone ? "install" : "hidden")
      : Notification.permission === "denied" ? "hidden" // already decided in Settings; don't nag
      : sub && s.subscribed ? "hidden" : "off";
  } catch { nudge.state = "hidden"; }
  if (Date.now() - store.get("nudgeLater", 0) < LATER_MS) nudge.state = "hidden";
  draw();
}

// The VAPID public key arrives as base64url; subscribe() wants the raw bytes.
const keyBytes = b64 => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(r => { if (!r.ok) throw new Error(url + " " + r.status); });

async function nudgeOn() {
  nudge.state = "busy"; draw();
  // Ask first, while the tap still counts as the reason for asking.
  const p = await Notification.requestPermission();
  if (p !== "granted") { nudge.state = p === "denied" ? "denied" : "off"; return draw(); }
  try {
    const reg = nudge.reg || await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(nudge.key) });
    await post("/api/push/subscribe", sub.toJSON());
    nudge.state = "on";
    draw();
    setTimeout(() => { nudge.state = "hidden"; draw(); }, 1600);
  } catch { nudge.state = "error"; draw(); }
}

function later() {
  if (nudge.state === "busy") return;
  if (nudge.state === "off" || nudge.state === "install" || nudge.state === "error") store.set("nudgeLater", Date.now());
  nudge.state = "hidden"; draw();
}

const LINES = {
  off: "a nudge at 10 pm with the moon phase, then at 1 am and 9:40 am only if the log is still blank.",
  install: "nudges need the home screen app. in Safari, tap share, then add to home screen, and open it from there.",
  busy: "one moment.",
  on: "nudges on. see you at 10.",
  denied: "notifications are off for this app. you can turn them on in iOS Settings, Notifications, Dashboard.",
  error: "that didn't go through. try again.",
};

function draw() {
  let d = $("#nudge");
  if (!d) {
    d = document.createElement("dialog");
    d.id = "nudge";
    d.setAttribute("aria-labelledby", "nudge-t");
    d.addEventListener("cancel", e => { e.preventDefault(); later(); }); // Escape or swipe-to-dismiss
    d.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (b) (b.dataset.nudge === "on" ? nudgeOn : later)();
    });
    $("#tv").appendChild(d);
  }
  const s = nudge.state;
  if (!LINES[s]) { if (d.open) d.close(); return; }
  const btns = s === "off" || s === "error" ? `<button class="nbtn" data-nudge="on">turn on moon log nudges</button><button class="nlink">not now</button>`
    : s === "install" ? `<button class="nbtn">got it</button>`
    : s === "denied" ? `<button class="nbtn">ok</button>` : "";
  d.innerHTML = `<h2 id="nudge-t">Moon log</h2><p class="meta" role="status">${LINES[s]}</p>${btns}`;
  if (!d.open) d.showModal();
}
