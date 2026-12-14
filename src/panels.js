// Read-only Notion panels: Deadlines (Application Atlas), Opportunities, Agent activity (Log)
// and Businesses (the Businesses view).
// GET /api/panels returns all three; each panel is { ok, ... } or { error }, so one failing
// source never blanks the others. Nothing here writes to Notion.
//
// Sources are data source ids in wrangler.toml [vars]: APPLICATIONS_DB, OPPORTUNITIES_DB, AGENT_LOG_DB, BUSINESSES_DB.
// Opportunities reads its schema by type (title, first date, first url), so pointing
// OPPORTUNITIES_DB at a new database is the only change needed.

const FRESH_MS = 5 * 60e3;        // a cached panel is refreshed in the background after this
const KEEP_S = 24 * 3600;         // and served stale for up to a day if Notion is down
const DEADLINE_DAYS = 21;
const ACTIVITY_DAYS = 7;

const notion = (env, id, body) => fetch(`https://api.notion.com/v1/data_sources/${id}/query`, {
  method: "POST",
  headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// Every page of a query, capped so one panel can't spend the rate limit (Notion allows about 2 calls a second).
async function queryAll(env, id, body, maxPages = 5) {
  const out = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const r = await notion(env, id, { ...body, page_size: 100, ...(cursor && { start_cursor: cursor }) });
    if (!r.ok) throw new Error(`Notion ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const d = await r.json();
    out.push(...d.results);
    if (!d.has_more) break;
    cursor = d.next_cursor;
  }
  return out;
}

const plain = (rt) => (rt || []).map((t) => t.plain_text).join("");
const text = (p) => p?.type === "title" ? plain(p.title) : p?.type === "rich_text" ? plain(p.rich_text) : "";
const shift = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
// The date as Notion stores it: day, plus the wall time and zone only when the source has them.
const when = (d) => d?.start ? { date: d.start.slice(0, 10), time: d.start.length > 10 ? d.start.slice(11, 16) : null, zone: d.time_zone || null } : null;

async function deadlines(env, today) {
  const rows = await queryAll(env, env.APPLICATIONS_DB, {
    filter: { or: [{ property: "Status", status: { equals: "To apply" } }, { property: "Status", status: { equals: "Tailoring" } }] },
    sorts: [{ property: "Deadline", direction: "ascending" }],
  });
  const last = shift(today, DEADLINE_DAYS);
  const items = rows
    .map((p) => ({ p, d: when(p.properties.Deadline?.date) }))
    .filter(({ d }) => d && d.date >= today && d.date <= last)
    .sort((a, b) => (a.d.date + (a.d.time || "99")).localeCompare(b.d.date + (b.d.time || "99")))
    .map(({ p, d }) => ({
      role: text(p.properties.Role) || "(untitled)",
      company: text(p.properties.Company),
      deadline: d,
      lane: p.properties.Lane?.select?.name || "",
      status: p.properties.Status?.status?.name || "",
      link: p.properties.Link?.url || "",
    }));
  return { ok: true, toApply: rows.filter((p) => p.properties.Status?.status?.name === "To apply").length, items };
}

async function opportunities(env) {
  if (!env.OPPORTUNITIES_DB) return { ok: true, unset: true, items: [] };
  const rows = await queryAll(env, env.OPPORTUNITIES_DB, { sorts: [{ timestamp: "created_time", direction: "descending" }] }, 1);
  return {
    ok: true,
    items: rows.slice(0, 12).map((p) => {
      const props = Object.entries(p.properties);
      const title = props.find(([, v]) => v.type === "title")?.[1];
      // Prefer a date column named like a deadline; otherwise the first date column.
      const date = (props.find(([k, v]) => v.type === "date" && /deadline|due|closes|apply/i.test(k)) || props.find(([, v]) => v.type === "date"))?.[1];
      const url = props.find(([, v]) => v.type === "url" && v.url)?.[1];
      return { what: text(title) || "(untitled)", deadline: when(date?.date), link: url?.url || "", added: p.created_time.slice(0, 10) };
    }),
  };
}

async function activity(env, today) {
  const rows = await queryAll(env, env.AGENT_LOG_DB, {
    filter: { property: "Date", date: { on_or_after: shift(today, 1 - ACTIVITY_DAYS) } },
    sorts: [{ property: "Date", direction: "descending" }, { timestamp: "created_time", direction: "descending" }],
  }, 2);
  return {
    ok: true,
    items: rows.map((p) => ({
      agent: p.properties.Agent?.select?.name || "",
      date: p.properties.Date?.date?.start?.slice(0, 10) || "",
      what: text(p.properties["What changed"]) || "(no summary)",
    })),
  };
}

// Businesses: one Notion row per business. Notion holds every number; a live source only
// replaces a number when it is set up (see ADAPTERS), so nothing here needs a key to work.
const STAGE = ["Live", "Pre-launch", "Building", "Idea", "Paused", "Stopped"];
const num = (p) => (typeof p?.number === "number" ? p.number : null);

// Stripe: payments tagged with metadata business=<the row's "Stripe tag">. Needs the
// STRIPE_SECRET_KEY secret (a restricted key with PaymentIntents read is enough).
async function stripeRevenue(env, tag, monthStart) {
  if (!/^[\w-]{1,60}$/.test(tag)) throw new Error("Stripe tag can only use letters, numbers, - and _");
  let total = 0, mtd = 0, page;
  for (let i = 0; i < 5; i++) {
    const q = new URLSearchParams({ query: `status:'succeeded' AND metadata['business']:'${tag}'`, limit: "100", ...(page && { page }) });
    const r = await fetch(`https://api.stripe.com/v1/payment_intents/search?${q}`, { headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` } });
    if (!r.ok) throw new Error(`Stripe ${r.status}`);
    const d = await r.json();
    for (const pi of d.data) {
      if (pi.currency !== "usd") continue;
      total += pi.amount_received / 100;
      if (pi.created * 1000 >= monthStart) mtd += pi.amount_received / 100;
    }
    if (!d.has_more) break;
    page = d.next_page;
  }
  return { revMtd: mtd, revTotal: total, revenueFrom: "Stripe" };
}
const ADAPTERS = [
  { when: (env, b) => env.STRIPE_SECRET_KEY && b.stripeTag, run: (env, b, ms) => stripeRevenue(env, b.stripeTag, ms) },
];

async function businesses(env, today) {
  const rows = await queryAll(env, env.BUSINESSES_DB, { sorts: [{ timestamp: "created_time", direction: "ascending" }] }, 1);
  const monthStart = Date.parse(today.slice(0, 8) + "01T05:00:00Z"); // about midnight Eastern; close enough for a monthly total
  const items = rows.map((p) => {
    const x = p.properties;
    return {
      name: text(x.Business) || "(untitled)",
      status: x.Status?.select?.name || "",
      line: text(x["One line"]),
      revMtd: num(x["Revenue MTD"]), revTotal: num(x["Revenue total"]), revenueFrom: "Notion",
      reach: num(x.Reach), reachFrom: text(x["Reach from"]),
      users: num(x.Users), testimonials: num(x.Testimonials),
      next: text(x["Next milestone"]), nextDate: when(x["Milestone date"]?.date),
      link: x.Link?.url || "", stripeTag: text(x["Stripe tag"]).trim(),
      updated: p.last_edited_time.slice(0, 10),
    };
  });
  // A live source that fails keeps the Notion numbers and says so, rather than blanking the row.
  await Promise.all(items.map(async (b) => {
    for (const a of ADAPTERS) {
      if (!a.when(env, b)) continue;
      try { Object.assign(b, await a.run(env, b, monthStart)); }
      catch (e) { console.error("business adapter:", e.message); b.adapterError = true; }
    }
    delete b.stripeTag;
  }));
  const rank = (s) => (STAGE.indexOf(s) + 1) || STAGE.length;
  items.sort((a, b) => rank(a.status) - rank(b.status));
  return { ok: true, items };
}

const PANELS = {
  deadlines: { need: "APPLICATIONS_DB", run: deadlines },
  opportunities: { need: null, run: opportunities },
  activity: { need: "AGENT_LOG_DB", run: activity },
  businesses: { need: "BUSINESSES_DB", run: businesses },
};

// One refresh per panel at a time in this isolate, so a burst of requests makes one Notion call.
const inflight = new Map();

// Cached like the calendar: fresh for 5 minutes, then the old copy is served while a
// background refresh runs. A failed refresh keeps the old copy; only a cold miss shows an error.
async function cachedPanel(name, env, ctx, today) {
  const { need, run } = PANELS[name];
  if (need && !env[need]) return { error: `Set ${need} in wrangler.toml` };
  const cache = caches.default;
  const key = new Request(`https://cache.internal/panels/${name}/${today}/${env[need] || env.OPPORTUNITIES_DB || "unset"}`);
  const refresh = () => {
    if (!inflight.has(name)) {
      inflight.set(name, run(env, today).then(async (data) => {
        await cache.put(key, new Response(JSON.stringify(data), {
          headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${KEEP_S}`, "X-Built": String(Date.now()) },
        }));
        return data;
      }).finally(() => inflight.delete(name)));
    }
    return inflight.get(name);
  };
  const hit = await cache.match(key);
  if (!hit) {
    try { return await refresh(); }
    catch (e) { console.error(`panel ${name}:`, e.message); return { error: /Notion 40[134]/.test(e.message) ? "Notion can't see this database" : "Notion didn't answer" }; }
  }
  if (Date.now() - Number(hit.headers.get("X-Built") || 0) > FRESH_MS) {
    ctx.waitUntil(refresh().catch((e) => console.error(`panel ${name} refresh:`, e.message)));
  }
  return hit.json();
}

export async function panelsApi(env, ctx, today) {
  const names = Object.keys(PANELS);
  const out = await Promise.all(names.map((n) => cachedPanel(n, env, ctx, today).catch((e) => { console.error("panels:", e.message); return { error: "Notion didn't answer" }; })));
  return Object.fromEntries(names.map((n, i) => [n, out[i]]));
}
