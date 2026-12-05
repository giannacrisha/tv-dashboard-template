// Moon log nudges: the settings card on the phone's Home tab. src/push.js sends them.
// nudgeHtml() is drawn by render() in index.html; taps arrive through nudgeTap().
const nudge = { state: "loading", key: "", reg: null };
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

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
      : !canPush ? (isIOS && !standalone ? "install" : "unsupported")
      : Notification.permission === "denied" ? "denied"
      : sub && s.subscribed ? "on" : "off";
  } catch { nudge.state = "hidden"; }
  render();
}

// The VAPID public key arrives as base64url; subscribe() wants the raw bytes.
const keyBytes = b64 => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(r => { if (!r.ok) throw new Error(url + " " + r.status); });

async function nudgeOn() {
  // Ask first, while the tap still counts as the reason for asking.
  const p = await Notification.requestPermission();
  if (p !== "granted") { nudge.state = p === "denied" ? "denied" : "off"; return render(); }
  try {
    const reg = nudge.reg || await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(nudge.key) });
    await post("/api/push/subscribe", sub.toJSON());
    nudge.state = "on";
  } catch { nudge.state = "error"; }
  render();
}

async function nudgeOff() {
  try {
    const sub = await nudge.reg?.pushManager.getSubscription();
    if (sub) { await post("/api/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    nudge.state = "off";
  } catch { nudge.state = "error"; }
  render();
}

function nudgeTap(what) {
  if (nudge.state === "busy") return;
  nudge.state = "busy"; render();
  (what === "on" ? nudgeOn : nudgeOff)();
}

function nudgeHtml() {
  const s = nudge.state;
  if (s === "hidden" || s === "loading") return "";
  const line = {
    install: "add this to your home screen first, then come back. in Safari: share, then add to home screen.",
    unsupported: "this browser can't show notifications.",
    denied: isIOS ? "notifications are blocked for this app. turn them back on in iOS Settings, Notifications, Dashboard."
      : "notifications are blocked for this site. allow them in the browser's site settings.",
    off: "a nudge at 10 pm, and a check at 1 am and 9:40 am only if the log is still blank.",
    on: "nudges on. 10 pm, then 1 am and 9:40 am only if the log is still blank.",
    error: "that didn't go through. try again.",
    busy: "one moment.",
  }[s];
  const btn = s === "off" || s === "error" ? `<button class="nbtn" data-nudge="on">turn on moon log nudges</button>`
    : s === "on" ? `<button class="nlink" data-nudge="off">turn off</button>` : "";
  return `<section class="card pcard nudge"><h2>Moon log</h2><p class="meta">${line}</p>${btn}</section>`;
}
