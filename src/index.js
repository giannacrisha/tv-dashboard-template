import ICAL from "ical.js";
import { isAuthed, login, logout } from "./auth.js";
import { logEntry, nightly, pushApi, pushTest } from "./push.js";
import { panelsApi } from "./panels.js";
import { markWake, planFor } from "./plan.js";
export { LoginGuard } from "./auth.js";

// Your timezone, from TIMEZONE in wrangler.toml (set at the start of each request).
let TZ = "America/New_York";
const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, max-age=60",
};

// Formatters are expensive to build, so make them once per isolate and timezone.
const LOCAL_FMTS = new Map();
function localFmt() {
  if (!LOCAL_FMTS.has(TZ)) LOCAL_FMTS.set(TZ, new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }));
  return LOCAL_FMTS.get(TZ);
}

// Today's date in your timezone as "YYYY-MM-DD".
const todayLocal = (now = new Date()) => partsLocal(now).date;

// Wall-clock parts of an absolute instant in your timezone.
function partsLocal(date) {
  const p = {};
  for (const x of localFmt().formatToParts(date)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

const ymd = (t) => `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;

// Timezones: ical.js only sees wall-clock times (VTIMEZONE blocks are stripped
// in prefilter, because expanding them costs most of the CPU budget). Each TZID
// is resolved with Intl, which carries the full IANA database.
const FMTS = new Map();
function fmtFor(tz) {
  let f = FMTS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric",
      day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    });
    FMTS.set(tz, f);
  }
  return f;
}

// The wall clock that instant `ms` shows in `tz`, encoded as a UTC timestamp.
function wallMs(ms, tz) {
  const p = {};
  for (const x of fmtFor(tz).formatToParts(ms)) p[x.type] = x.value;
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
}

// Absolute instant (ms) of ICAL.Time `t` read as wall-clock time in `tz`.
function instant(t, tz) {
  const w = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second);
  if (t.zone === ICAL.Timezone.utcTimezone) return w;
  const guess = w - (wallMs(w, tz) - w);
  return w - (wallMs(guess, tz) - guess);
}

// TZID of a property, validated. No TZID (floating) means your timezone.
function tzOf(prop, title, warnings) {
  const tz = prop && prop.getParameter("tzid");
  if (!tz) return TZ;
  try { fmtFor(tz); return tz; } catch {
    warnings.push(`Unknown TZID "${tz}" on "${title}", shown in ${TZ}`);
    return TZ;
  }
}

// Cheap text pass: keep only VEVENTs that could touch today, so ical.js
// parses a few dozen events instead of the whole history (Worker CPU limit).
// Plain indexOf scanning; only kept blocks get unfolded.
function prefilter(text, today) {
  const day = (off) => new Date(Date.parse(today + "T12:00:00Z") + off * 86400e3).toISOString().slice(0, 10).replace(/-/g, "");
  const lo = day(-1), hi = day(1);
  const unfold = (b) => b.replace(/\r?\n[ \t]/g, "");
  // First 8-digit date after "\nNAME" (DTSTART;TZID=...:20261203T...).
  const dateOf = (b, name) => {
    let i = b.indexOf("\n" + name);
    while (i !== -1 && /[A-Z-]/.test(b[i + 1 + name.length])) i = b.indexOf("\n" + name, i + 1);
    if (i === -1) return undefined;
    const c = b.indexOf(":", i);
    return b.slice(c + 1, c + 9);
  };

  const first = text.indexOf("BEGIN:VEVENT");
  if (first === -1) return text;
  const head = unfold(text.slice(0, first)).replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r?\n?/g, "");
  const keep = [];
  let pos = first;
  while (pos !== -1) {
    const stop = text.indexOf("END:VEVENT", pos);
    if (stop === -1) break;
    const raw = text.slice(pos - 1, stop + 10); // leading "\n" so "\nNAME" matches the first line too
    pos = text.indexOf("BEGIN:VEVENT", stop);

    const start = dateOf(raw, "DTSTART");
    if (!start || start > hi) continue;
    const rid = dateOf(raw, "RECURRENCE-ID");
    if (rid && rid >= lo && rid <= hi) { keep.push(raw.slice(1)); continue; }
    if (raw.includes("\nRRULE")) {
      const b = unfold(raw);
      const until = (b.match(/\nRRULE:[^\r\n]*UNTIL=(\d{8})/) || [])[1];
      if (!until || until >= lo) keep.push(b.slice(1));
      continue;
    }
    const endDate = dateOf(raw, "DTEND") || start;
    if (endDate >= lo) keep.push(raw.slice(1));
  }
  return head + keep.map(unfold).join("\r\n") + "\r\nEND:VCALENDAR";
}

async function getEvents(env, warnings, today) {
  const r = await fetch(env.ICS_URL);
  if (!r.ok) throw new Error(`ICS HTTP ${r.status}`);
  const text = prefilter(await r.text(), today);

  const comp = new ICAL.Component(ICAL.parse(text));

  const dayStart = new Date(`${today}T00:00:00Z`).getTime() - 36 * 3600e3; // generous window
  const dayEnd = dayStart + 84 * 3600e3;

  const vevents = comp.getAllSubcomponents("vevent");
  // Group overrides (RECURRENCE-ID) with their master so exceptions apply.
  // Google splits a series on "this and following" edits into several masters
  // that share one UID, so keep every master per UID.
  const masters = new Map();
  const overrides = [];
  for (const ve of vevents) {
    const ev = new ICAL.Event(ve, { exceptions: [] }); // else ical.js relates every override in the file, across UIDs
    if (ev.isRecurrenceException()) overrides.push(ev);
    else if (masters.has(ev.uid)) masters.get(ev.uid).push(ev);
    else masters.set(ev.uid, [ev]);
  }
  for (const ov of overrides) {
    const list = masters.get(ov.uid);
    if (!list) { masters.set(ov.uid + ov.recurrenceId.toString(), [ov]); continue; }
    // The override belongs to the latest split that started on or before it.
    let m = list[0];
    for (const c of list) if (c.startDate.compare(ov.recurrenceId) <= 0 && c.startDate.compare(m.startDate) > 0) m = c;
    m.relateException(ov);
  }

  const out = [];
  const add = (ev, start, end) => {
    if (ev.component.getFirstPropertyValue("status") === "CANCELLED") return;
    const title = ev.summary || "(no title)";
    if (start.isDate) {
      // All-day: DTEND is exclusive.
      const s = ymd(start);
      const e = end ? ymd(end) : s;
      if (s <= today && (today < e || (s === e && s === today))) out.push({ allDay: true, title });
      return;
    }
    const c = ev.component;
    const tzS = tzOf(c.getFirstProperty("dtstart"), title, warnings);
    const tzE = c.hasProperty("dtend") ? tzOf(c.getFirstProperty("dtend"), title, warnings) : tzS;
    const sd = instant(start, tzS);
    const ed = end ? instant(end, tzE) : sd;
    const s = partsLocal(sd), e = partsLocal(ed);
    if (s.date > today || (e.date < today) || (e.date === today && e.time === "00:00" && s.date < today)) return;
    out.push({
      start: s.date < today ? "00:00" : s.time,
      end: e.date > today ? "23:59" : e.time,
      title,
    });
  };

  for (const ev of [...masters.values()].flat()) {
    try {
    if (ev.isRecurring()) {
      // Expand RRULE/RDATE ourselves and check EXDATE afterwards. ical.js's own
      // iterator retries past every EXDATE, which blows the CPU budget on series
      // whose remaining instances are all excluded.
      const c = ev.component;
      // Window on wall-clock dates (cheap integer compare); +/- a day covers any UTC offset.
      const key = (t) => t.year * 10000 + t.month * 100 + t.day;
      const shift = (days) => { const d = new Date(dayStart + 36 * 3600e3 + days * 86400e3); return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); };
      const loKey = shift(-15), hiKey = shift(2);
      const inWindow = (t) => { const k = key(t); return k >= loKey && k <= hiKey; };
      const tzS = tzOf(c.getFirstProperty("dtstart"), ev.summary, warnings);
      // EXDATEs keyed as wall-clock time in the series' zone; only an EXDATE
      // written in a different zone (or UTC) needs an Intl conversion.
      const wall = (v) => (v.isDate ? "D" + ymd(v) : Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second));
      const ex = new Set();
      for (const p of c.getAllProperties("exdate")) {
        const tz = tzOf(p, ev.summary, warnings);
        for (const v of p.getValues()) {
          const sameZone = v.isDate || (tz === tzS && v.zone !== ICAL.Timezone.utcTimezone);
          ex.add(sameZone ? wall(v) : wallMs(instant(v, tz), tzS));
        }
      }
      const cands = [];
      for (const p of c.getAllProperties("rrule")) {
        const rule = p.getFirstValue();
        // UNTIL is usually UTC; restate it as wall time in the series' zone so
        // it compares correctly against the wall-clock occurrences.
        if (rule.until && !rule.until.isDate && rule.until.zone === ICAL.Timezone.utcTimezone && !ev.startDate.isDate) {
          const w = new Date(wallMs(instant(rule.until, "UTC"), tzS));
          rule.until = new ICAL.Time({
            year: w.getUTCFullYear(), month: w.getUTCMonth() + 1, day: w.getUTCDate(),
            hour: w.getUTCHours(), minute: w.getUTCMinutes(), second: w.getUTCSeconds(),
          });
        }
        // Without COUNT, a DAILY/WEEKLY series can start any whole number of
        // periods later and yield the same instances. Jump close to the window
        // instead of walking from the first occurrence (CPU budget).
        let start = ev.startDate;
        const days = { DAILY: 1, WEEKLY: 7 }[rule.freq];
        if (days && !rule.count) {
          const period = days * (rule.interval || 1);
          const gap = Math.floor((dayStart - start.toJSDate().getTime()) / 86400e3) - 16;
          const skip = Math.floor(gap / period);
          if (skip > 0) { start = start.clone(); start.adjust(skip * period, 0, 0, 0); }
        }
        const it = rule.iterator(start);
        let n, guard = 0;
        while ((n = it.next()) && guard++ < 20000) {
          if (key(n) > hiKey) break;
          if (inWindow(n)) cands.push(n.clone());
        }
      }
      for (const p of c.getAllProperties("rdate")) {
        for (const v of p.getValues()) if (v instanceof ICAL.Time && inWindow(v)) cands.push(v);
      }
      const seen = new Set();
      for (const n of cands) {
        // ical.js can yield the same occurrence twice when iteration starts after DTSTART.
        const id = n.toString();
        if (seen.has(id)) continue;
        seen.add(id);
        if (ex.has(n.zone === ICAL.Timezone.utcTimezone ? wallMs(instant(n, "UTC"), tzS) : wall(n))) continue;
        const d = ev.getOccurrenceDetails(n);
        add(d.item, d.startDate, d.endDate);
      }
    } else {
      add(ev, ev.startDate, ev.endDate);
    }
    } catch (err) {
      warnings.push(`Skipped "${ev.summary}": ${err.message}`);
    }
  }

  const timed = out.filter((e) => !e.allDay).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
  const allDay = out.filter((e) => e.allDay);
  return [...timed, ...allDay];
}

// Cache the computed event list, keyed by local day. Fresh for 60s; after that
// the old copy is still served while a background refresh runs, so a refresh
// that hits the Worker CPU limit never reaches the TV as an error.
const FRESH_MS = 60e3;

async function cachedEvents(env, ctx, warnings, bypass, day = todayLocal()) {
  const cache = caches.default;
  const key = new Request(`https://cache.internal/events/${day}`);
  // Today refreshes every minute; other days change rarely, so every 30 minutes.
  const fresh = day === todayLocal() ? FRESH_MS : 30 * 60e3;
  const refresh = async () => {
    const events = await getEvents(env, warnings, day);
    await cache.put(key, new Response(JSON.stringify(events), {
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400", "X-Built": String(Date.now()) },
    }));
    return events;
  };
  if (bypass) return refresh();

  const hit = await cache.match(key);
  if (!hit) return refresh();
  if (Date.now() - Number(hit.headers.get("X-Built") || 0) > fresh) {
    ctx.waitUntil(refresh().catch((e) => console.error("calendar refresh:", e.message)));
  }
  return hit.json();
}

async function getTasks(env) {
  const today = todayLocal();
  const r = await fetch(`https://api.notion.com/v1/databases/${env.NOTION_DB}/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      filter: {
        and: [
          { property: "✓", checkbox: { equals: false } },
          { or: [
            { property: "Do Date", date: { on_or_before: today } },
            { property: "Due", date: { on_or_before: today } },
          ] },
        ],
      },
      sorts: [{ property: "Do Date", direction: "ascending" }],
      page_size: 100,
    }),
  });
  if (!r.ok) throw new Error(`Notion HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const data = await r.json();
  return data.results
    .filter((p) => {
      const s = p.properties.Status;
      const name = s?.status?.name ?? s?.select?.name;
      return name !== "💤 Someday";
    })
    .map((p) => {
      const due = p.properties.Due?.date?.start;
      return {
        id: p.id,
        title: p.properties.Task?.title?.map((t) => t.plain_text).join("") || "(untitled)",
        done: !!p.properties["✓"]?.checkbox,
        due: !!due && due.slice(0, 10) <= today,
        // For the day plan (src/plan.js). A tasks database without these columns still works.
        minutes: p.properties.Minutes?.number ?? null,
        status: p.properties.Status?.status?.name ?? p.properties.Status?.select?.name ?? "",
      };
    });
}

// ---- Habit Log: one Notion row per habit per day (Habit select, Date, Done) ----
const notion = (env, path, method, body) => fetch(`https://api.notion.com/v1/${path}`, {
  method,
  headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
  body: body && JSON.stringify(body),
});
const NO_STORE = { ...HEADERS, "Cache-Control": "no-store" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: NO_STORE });
const dayOffset = (day) => (Date.parse(day + "T12:00:00Z") - Date.parse(todayLocal() + "T12:00:00Z")) / 864e5;

// Two logs share one shape: a row per item per day with Date and Done. Habits key on
// the Habit select; routines key on "Morning|<step>" or "Night|<step>".
const plain = (rt) => (rt || []).map((t) => t.plain_text).join("");
const LOGS = {
  habits: {
    db: "HABITS_DB", days: 90,
    keyOf: (p) => p.properties.Habit?.select?.name,
    valid: (k) => /^[^|]{1,100}$/.test(k), // names come from public/config.js
    match: (k) => [{ property: "Habit", select: { equals: k } }],
    props: (k) => ({ Habit: { select: { name: k } } }),
    title: (k) => k,
  },
  routines: {
    db: "ROUTINES_DB", days: 1,
    keyOf: (p) => { const r = p.properties.Routine?.select?.name, st = plain(p.properties.Step?.rich_text); return r && st ? `${r}|${st}` : null; },
    valid: (k) => /^(Morning|Night)\|[^|]{1,150}$/.test(k),
    match: (k) => [{ property: "Routine", select: { equals: k.split("|")[0] } }, { property: "Step", rich_text: { equals: k.split("|")[1] } }],
    props: (k) => ({ Routine: { select: { name: k.split("|")[0] } }, Step: { rich_text: [{ text: { content: k.split("|")[1] } }] } }),
    title: (k) => k.split("|")[1],
  },
};

// Done rows from the last few days (habits: 90, for streaks) plus every row for today.
async function getLog(env, log) {
  const from = new Date(Date.parse(todayLocal() + "T12:00:00Z") - log.days * 864e5).toISOString().slice(0, 10);
  const out = [];
  let cursor;
  for (let page = 0; page < 5; page++) {
    const r = await notion(env, `databases/${env[log.db]}/query`, "POST", {
      filter: { and: [
        { property: "Date", date: { on_or_after: from } },
        { or: [{ property: "Done", checkbox: { equals: true } }, { property: "Date", date: { equals: todayLocal() } }] },
      ] },
      page_size: 100, ...(cursor && { start_cursor: cursor }),
    });
    if (!r.ok) throw new Error(`Notion log HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const d = await r.json();
    for (const p of d.results) {
      const key = log.keyOf(p), date = p.properties.Date?.date?.start?.slice(0, 10);
      if (key && date) out.push({ key, habit: key, date, done: !!p.properties.Done?.checkbox });
    }
    if (!d.has_more) break;
    cursor = d.next_cursor;
  }
  return out;
}

// Tick or untick one item for one day, creating the row if the day doesn't have one yet.
async function setLog(env, log, key, date, done) {
  const db = env[log.db];
  const q = await notion(env, `databases/${db}/query`, "POST", {
    filter: { and: [...log.match(key), { property: "Date", date: { equals: date } }] }, page_size: 5,
  });
  if (!q.ok) throw new Error(`Notion log lookup HTTP ${q.status}`);
  const rows = (await q.json()).results;
  const props = { Done: { checkbox: done }, Source: { select: { name: "TV" } } };
  const day = new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const r = rows.length
    ? await notion(env, `pages/${rows[0].id}`, "PATCH", { properties: props })
    : await notion(env, "pages", "POST", { parent: { database_id: db }, properties: {
        ...props, ...log.props(key),
        Entry: { title: [{ text: { content: `${log.title(key)} · ${day}` } }] },
        Date: { date: { start: date } },
      } });
  if (!r.ok) throw new Error(`Notion log write HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

// Sent with every response. The page is plain HTML with inline script and styles,
// so the policy mostly limits where it can load from and send to, and stops other
// sites from framing it. Übersicht's local widget server (127.0.0.1:41416) may frame it.
const SECURITY = {
  "Strict-Transport-Security": "max-age=31536000",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self' https://api.open-meteo.com; frame-ancestors 'self' http://127.0.0.1:41416; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Plain http would send the sign-in code unencrypted. Cloudflare marks the scheme the
    // visitor used; wrangler dev doesn't, so local testing stays on http.
    if (request.headers.get("X-Forwarded-Proto") === "http") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    const res = await route(request, env, ctx, url);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY)) out.headers.set(k, v);
    return out;
  },
  // Cron (wrangler.toml): the nightly log nudges in src/push.js.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(nightly(event, env));
  },
};

async function route(request, env, ctx, url) {
    TZ = env.TIMEZONE || "America/New_York";
    // Public: the login page shows the favicon, and a phone fetches the manifest and icons
    // without cookies when it adds the dashboard to its home screen.
    if (/^\/(favicon\.svg|manifest\.webmanifest|sw\.js|icons\/[\w-]+\.png)$/.test(url.pathname)) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/push/test") return pushTest(request, env); // its own secret, no cookie
    if (url.pathname === "/log") return logEntry(request, env); // LOG_TOKEN, no cookie
    if (url.pathname === "/login") return login(request, env);
    if (url.pathname === "/logout") return logout();
    if (!(await isAuthed(request, env))) {
      if (url.pathname.startsWith("/api/")) return new Response('{"error":"unauthorized"}', { status: 401, headers: { ...HEADERS, "Cache-Control": "no-store" } });
      const login = new URL("/login", url);
      if (url.pathname + url.search !== "/") login.searchParams.set("next", url.pathname + url.search);
      return Response.redirect(login, 302);
    }
    // One day's events, for the month view and tomorrow's first event. One day per
    // request keeps each call inside the free plan's CPU limit.
    if (url.pathname === "/api/day") {
      const day = url.searchParams.get("date") || "";
      const off = (Date.parse(day + "T12:00:00Z") - Date.parse(todayLocal() + "T12:00:00Z")) / 864e5;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !(off >= -45 && off <= 75)) {
        return new Response('{"error":"date must be YYYY-MM-DD within about two months of today"}', { status: 400, headers: HEADERS });
      }
      const warnings = [];
      try {
        return new Response(JSON.stringify({ date: day, events: await cachedEvents(env, ctx, warnings, false, day) }), { headers: HEADERS });
      } catch (e) {
        console.error("calendar day:", e.message);
        return new Response('{"error":"calendar unavailable"}', { status: 502, headers: HEADERS });
      }
    }
    // Ticking a task on the TV ticks ✓ on its Notion page. JSON-only, so a plain
    // cross-site form can't trigger it (the cookie is SameSite=Lax as well).
    if (url.pathname === "/api/task") {
      if (request.method !== "POST" || !(request.headers.get("Content-Type") || "").startsWith("application/json")) {
        return new Response('{"error":"POST JSON"}', { status: 405, headers: HEADERS });
      }
      let body;
      try { body = await request.json(); } catch { body = {}; }
      if (!/^[0-9a-f-]{32,36}$/i.test(body.id || "") || typeof body.done !== "boolean") {
        return new Response('{"error":"need id and done"}', { status: 400, headers: HEADERS });
      }
      const r = await fetch(`https://api.notion.com/v1/pages/${body.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
        body: JSON.stringify({ properties: { "✓": { checkbox: body.done }, "Completed On": { date: body.done ? { start: todayLocal() } : null } } }),
      });
      if (!r.ok) {
        console.error("notion update:", r.status, (await r.text()).slice(0, 200));
        return new Response(JSON.stringify({ error: "notion " + r.status }), { status: 502, headers: HEADERS });
      }
      return new Response('{"ok":true}', { headers: HEADERS });
    }
    if (url.pathname.startsWith("/api/push/")) return pushApi(request, env, url.pathname.slice(10));
    // The first sign of the day that you're up (a remote press, a tap, opening the page on a
    // phone). The day plan starts from this time. JSON-only, like the other writes.
    if (url.pathname === "/api/wake") {
      if (request.method !== "POST" || !(request.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "POST JSON" }, 405);
      const now = partsLocal(new Date());
      try { return json({ wake: await markWake(env, now.date, now.time) }); }
      catch (e) { console.error("wake:", e.message); return json({ wake: null }); }
    }
    // Deadlines, Opportunities, Agent activity and Businesses (src/panels.js). Read-only, cached per panel.
    if (url.pathname === "/api/panels") {
      if (request.method !== "GET") return json({ error: "GET only" }, 405);
      return json({ today: todayLocal(), ...(await panelsApi(env, ctx, todayLocal())) });
    }
    const logName = { "/api/habits": "habits", "/api/routines": "routines" }[url.pathname];
    if (logName) {
      const log = LOGS[logName];
      if (request.method === "GET") {
        try { return json({ today: todayLocal(), rows: await getLog(env, log) }); }
        catch (e) { console.error(logName + ":", e.message); return json({ error: "notion unavailable" }, 502); }
      }
      if (request.method !== "POST" || !(request.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "GET, or POST JSON" }, 405);
      let b;
      try { b = await request.json(); } catch { b = {}; }
      const key = b.key ?? b.habit, off = dayOffset(b.date || "");
      if (!log.valid(key || "") || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || "") || !(off >= -7 && off <= 1) || typeof b.done !== "boolean") {
        return json({ error: "need key, date within the last week, and done" }, 400);
      }
      try { await setLog(env, log, key, b.date, b.done); return json({ ok: true }); }
      catch (e) { console.error(logName + " write:", e.message); return json({ error: "notion unavailable" }, 502); }
    }
    if (url.pathname !== "/api/feed") return env.ASSETS.fetch(request);

    const warnings = [];
    const [ev, tk] = await Promise.allSettled([cachedEvents(env, ctx, warnings, url.searchParams.has("debug")), getTasks(env)]);
    if (ev.status === "rejected") console.error("calendar:", ev.reason?.message);
    if (tk.status === "rejected") console.error("notion:", tk.reason?.message);
    for (const w of warnings) console.warn(w);

    // Past events stay in: the day view draws them faded on the timeline.
    const body = {
      date: todayLocal(),
      timezone: TZ,
      events: ev.status === "fulfilled" ? ev.value : [],
      tasks: tk.status === "fulfilled" ? tk.value : [],
    };
    // The plan needs both the calendar and the tasks; with either one down it is left out
    // rather than laid over events it can't see.
    if (ev.status === "fulfilled" && tk.status === "fulfilled") {
      try { body.plan = await planFor(env, { day: body.date, time: partsLocal(new Date()).time, events: body.events, tasks: body.tasks }); }
      catch (e) { console.error("plan:", e.message); }
    }
    if (url.searchParams.has("debug")) {
      body._debug = { calendar: ev.reason?.message ?? "ok", notion: tk.reason?.message ?? "ok", warnings };
    }
    return new Response(JSON.stringify(body), { headers: HEADERS });
}
