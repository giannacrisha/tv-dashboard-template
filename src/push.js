// Nightly log nudges: web push to phones that added the dashboard to their home screen.
// Off unless LOG_DB, LOG_URL, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT and the
// SUBS KV namespace are all set. The cron in wrangler.toml calls nightly() and it only acts
// at three local times, each sent only if the log has no row for that day yet.

import { buildPushPayload } from "@block65/webcrypto-web-push";

export const pushEnabled = (env) =>
  !!(env.SUBS && env.LOG_DB && env.LOG_URL && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);

const enc = new TextEncoder();
const keyOf = async (endpoint) =>
  "sub:" + [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(endpoint)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const reply = (o, status = 200) => o === null
  ? new Response(null, { status: 204 })
  : new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

// Signed-in routes: /api/push/status, /api/push/subscribe, /api/push/unsubscribe.
export async function pushApi(request, env, path) {
  if (path === "status") {
    if (!pushEnabled(env)) return reply({ enabled: false });
    const endpoint = new URL(request.url).searchParams.get("endpoint");
    return reply({ enabled: true, publicKey: env.VAPID_PUBLIC_KEY, subscribed: !!endpoint && !!(await env.SUBS.get(await keyOf(endpoint))) });
  }
  if (!pushEnabled(env)) return reply({ error: "push is not set up" }, 404);
  if (request.method !== "POST" || !(request.headers.get("Content-Type") || "").startsWith("application/json")) return reply({ error: "POST JSON" }, 405);
  let b;
  try { b = await request.json(); } catch { b = {}; }
  const endpoint = typeof b.endpoint === "string" && b.endpoint.length < 1000 && b.endpoint.startsWith("https://") ? b.endpoint : "";
  if (!endpoint) return reply({ error: "need an https endpoint" }, 400);
  if (path === "unsubscribe") { await env.SUBS.delete(await keyOf(endpoint)); return reply(null); }
  if (path !== "subscribe") return reply({ error: "not found" }, 404);
  const { p256dh, auth } = b.keys || {};
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) return reply({ error: "need keys" }, 400);
  await env.SUBS.put(await keyOf(endpoint), JSON.stringify({ endpoint, keys: { p256dh, auth } }));
  return reply(null);
}

// True if the request carries "Authorization: Bearer <secret>". Compares hashes so timing says nothing.
async function bearerOk(request, secret) {
  if (!secret) return false;
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer /, "");
  const [a, b] = await Promise.all([given, secret].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// POST /api/push/test with "Authorization: Bearer <PUSH_ADMIN_SECRET>" sends tonight's
// wind-down message to every phone right away, without checking the log.
export async function pushTest(request, env) {
  if (!env.PUSH_ADMIN_SECRET || !pushEnabled(env)) return reply({ error: "not found" }, 404);
  if (request.method !== "POST" || !(await bearerOk(request, env.PUSH_ADMIN_SECRET))) return reply({ error: "unauthorized" }, 401);
  return reply(await sendAll(env, message("wind", localNow(env).date, env)));
}

// ---- POST /log: quick Moon Log capture ----
// "Authorization: Bearer <LOG_TOKEN>" and { text }. Files the text under the log's date (before
// 5 am counts as the night before): appended to that day's page, or a new "MM/DD" page.
const LOG_ORIGIN = "https://tv.giannacrisha.com";
const CORS = { "Access-Control-Allow-Origin": LOG_ORIGIN, Vary: "Origin" };
const logReply = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS } });
const notion25 = (env, path, method, body) => fetch(`https://api.notion.com/v1/${path}`, {
  method,
  headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
  body: body && JSON.stringify(body),
});

// Paragraphs split on blank lines; Notion caps a text run at 2000 characters and a request at 100 blocks.
const paragraphs = (text) => text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  .flatMap((p) => p.match(/[\s\S]{1,2000}/g))
  .slice(0, 100)
  .map((content) => ({ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content } }] } }));

export async function logEntry(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" } });
  }
  if (request.method !== "POST") return logReply({ ok: false, error: "POST only" }, 405);
  if (!(await bearerOk(request, env.LOG_TOKEN))) return logReply({ ok: false, error: "unauthorized" }, 401);
  let b;
  try { b = await request.json(); } catch { b = {}; }
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text || text.length > 20000) return logReply({ ok: false, error: "need text, up to 20000 characters" }, 400);

  const now = localNow(env), date = now.time < "05:00" ? addDays(now.date, -1) : now.date;
  const blocks = paragraphs(text);
  try {
    const q = await notion25(env, `data_sources/${env.LOG_DB}/query`, "POST", { filter: { property: "Date", date: { equals: date } }, page_size: 1 });
    if (!q.ok) throw new Error(`query HTTP ${q.status}: ${(await q.text()).slice(0, 200)}`);
    let page = (await q.json()).results[0];
    if (page) {
      const r = await notion25(env, `blocks/${page.id}/children`, "PATCH", { children: blocks });
      if (!r.ok) throw new Error(`append HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    } else {
      const r = await notion25(env, "pages", "POST", {
        parent: { type: "data_source_id", data_source_id: env.LOG_DB },
        properties: { Name: { title: [{ text: { content: `${date.slice(5, 7)}/${date.slice(8, 10)}` } }] }, Date: { date: { start: date } } },
        children: blocks,
      });
      if (!r.ok) throw new Error(`create HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
      page = await r.json();
    }
    return logReply({ ok: true, date, url: page.url });
  } catch (e) {
    console.error("moon log entry:", e.message);
    return logReply({ ok: false, error: "notion unavailable" }, 502);
  }
}

// ---- the nightly check ----

// Local wall-clock date and time in TIMEZONE.
function localNow(env, at = Date.now()) {
  const p = {};
  for (const x of new Intl.DateTimeFormat("en-CA", {
    timeZone: env.TIMEZONE || "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const addDays = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// Which day each nudge asks about: tonight's wind-down checks today, the other two check last night.
const NUDGES = { "22:00": ["wind", 0], "01:00": ["backstop", -1], "09:40": ["rescue", -1] };

// Moon phase from a known new moon and the mean synodic month.
function moon(at = Date.now()) {
  const SYN = 29.530588853;
  const age = ((((at - Date.UTC(2000, 0, 6, 18, 14)) / 864e5) % SYN) + SYN) % SYN;
  const lit = Math.round(((1 - Math.cos((2 * Math.PI * age) / SYN)) / 2) * 100);
  const names = ["new moon", "waxing crescent", "first quarter", "waxing gibbous", "full moon", "waning gibbous", "last quarter", "waning crescent"];
  return { name: names[Math.floor((age / SYN) * 8 + 0.5) % 8], lit };
}

function message(kind, date, env) {
  const m = moon();
  const body = {
    wind: `${m.name}, ${m.lit} percent. moon log is open whenever you are.`,
    backstop: `still up. want to dump the day before you sleep? it files as ${date.slice(5, 7)}/${date.slice(8, 10)}`,
    rescue: "last night is still blank. one line is enough to keep it.",
  }[kind];
  return { title: "moon log", body, tag: "moon-log", url: env.LOG_URL };
}

// True if the log has a row for the date. Throws on any Notion error, so nothing is sent.
async function logged(env, date) {
  const r = await fetch(`https://api.notion.com/v1/data_sources/${env.LOG_DB}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
    body: JSON.stringify({ filter: { property: "Date", date: { equals: date } }, page_size: 1 }),
  });
  if (!r.ok) throw new Error(`Notion HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).results.length > 0;
}

export async function nightly(event, env) {
  if (!pushEnabled(env)) return;
  const now = localNow(env, event.scheduledTime), nudge = NUDGES[now.time];
  if (!nudge) return;
  const [kind, offset] = nudge, date = addDays(now.date, offset);
  // The 1 am hour happens twice the night clocks fall back; send once.
  const once = `sent:${kind}:${date}`;
  if (await env.SUBS.get(once)) return;
  try {
    if (await logged(env, date)) return;
  } catch (e) {
    console.error(`moon log ${kind}: not sent,`, e.message);
    return;
  }
  await env.SUBS.put(once, "1", { expirationTtl: 3 * 86400 });
  console.log(`moon log ${kind}:`, JSON.stringify(await sendAll(env, message(kind, date, env))));
}

// Sends to every saved phone; a phone that unsubscribed or reinstalled answers 404 or 410 and is dropped.
async function sendAll(env, msg) {
  const vapid = { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };
  const out = { sent: 0, removed: 0, failed: 0 };
  let cursor;
  do {
    const page = await env.SUBS.list({ prefix: "sub:", cursor });
    for (const { name } of page.keys) {
      const sub = await env.SUBS.get(name, "json");
      if (!sub) continue;
      try {
        const res = await fetch(sub.endpoint, await buildPushPayload({ data: JSON.stringify(msg), options: { ttl: 3600, urgency: "normal", topic: "moon-log" } }, sub, vapid));
        if (res.status === 404 || res.status === 410) { await env.SUBS.delete(name); out.removed++; }
        else if (res.ok) out.sent++;
        else { out.failed++; console.error("push:", res.status, (await res.text()).slice(0, 200)); }
      } catch (e) { out.failed++; console.error("push:", e.message); }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}
