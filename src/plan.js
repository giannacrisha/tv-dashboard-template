// The day plan: today's open tasks laid into the gaps between calendar events, starting
// a little after the first sign that you're up. Nothing here runs on a clock. The page
// sends one wake ping a day (POST /api/wake); every feed request after that returns the
// plan, and a block that ends unticked slides forward instead of going overdue.
//
// State lives in the SUBS KV namespace (wake:<day> and plan:<day>, kept three days).
// Without that namespace there is no plan and the dashboard shows its usual task list.

export const PLAN = {
  leadMin: 30,           // first block starts this long after the wake ping
  gapMin: 15,            // breathing room between blocks, and around calendar events
  lastEnd: 20 * 60 + 40, // nothing is planned to end after 8:40 pm
  earliestWake: 4 * 60,  // a ping before 4 am is still last night
  maxFocus: 3,           // tasks longer than quickMin
  quickMin: 15,          // tasks this short or shorter are quick ones
  quickTotal: 60,        // quick tasks stop being added past this many minutes
  defaultMin: 30,        // a task with no Minutes
  maxMin: 120,
};

const TTL = 3 * 86400;
export const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const pad = (n) => String(n).padStart(2, "0");
export const toTime = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const ceil5 = (m) => Math.ceil(m / 5) * 5;
const minutesOf = (t) => Math.min(PLAN.maxMin, Math.max(5, Math.round(t.minutes) || PLAN.defaultMin));

// Which tasks make today's plan: yours only, due ones first, then the order Notion gave.
export function pick(tasks) {
  const mine = tasks.filter((t) => t.id && !t.done && !/Claude|Waiting/.test(t.status || ""));
  const ordered = [...mine.filter((t) => t.due), ...mine.filter((t) => !t.due)];
  const out = [];
  let focus = 0, quick = 0;
  for (const t of ordered) {
    const min = minutesOf(t);
    if (min <= PLAN.quickMin) {
      if (quick + min > PLAN.quickTotal) continue;
      quick += min;
    } else {
      if (focus >= PLAN.maxFocus) continue;
      focus++;
    }
    out.push({ id: t.id, title: t.title, min });
  }
  return out;
}

// Timed calendar events as [start, end] minutes, widened by the gap on both sides.
export function busyOf(events) {
  return events.filter((e) => !e.allDay && e.start && e.end)
    .map((e) => { const s = toMin(e.start), en = toMin(e.end); return [s - PLAN.gapMin, (en > s ? en : 1440) + PLAN.gapMin]; })
    .sort((a, b) => a[0] - b[0]);
}
const clash = (busy, s, e) => busy.find(([bs, be]) => s < be && e > bs);

// Earliest slot for each task in turn, from `from`. A task that no longer fits today is left out.
export function layout(queue, busy, from) {
  const out = [];
  let cursor = ceil5(from);
  for (const t of queue) {
    let s = cursor, hit;
    while ((hit = clash(busy, s, s + t.min))) s = ceil5(hit[1]);
    if (s + t.min > PLAN.lastEnd) continue;
    out.push({ id: t.id, start: s, end: s + t.min });
    cursor = s + t.min + PLAN.gapMin;
  }
  return out;
}

// Stored blocks stay put so times don't drift between refreshes. They are laid out again
// only when the set of tasks changes (one ticked, one added), a block has ended unticked,
// or the calendar moved onto a block that hasn't started. A block in progress is kept.
export function replan(stored, queue, busy, now, wake) {
  const sig = queue.map((t) => t.id).join(",");
  const old = stored?.blocks || [];
  const stale = !stored || stored.sig !== sig || old.some((b) => b.end <= now) ||
    old.some((b) => b.start > now && clash(busy, b.start, b.end));
  if (!stale) return { sig, blocks: old, changed: false };
  const ids = new Set(queue.map((t) => t.id));
  const active = old.find((b) => b.start <= now && now < b.end && ids.has(b.id));
  const from = Math.max(wake + PLAN.leadMin, now, active ? active.end + PLAN.gapMin : 0);
  const blocks = [...(active ? [active] : []), ...layout(queue.filter((t) => t.id !== active?.id), busy, from)];
  return { sig, blocks, changed: true };
}

// First ping of the day wins; later ones return the stored time.
export async function markWake(env, day, time) {
  if (!env.SUBS) return null;
  const key = "wake:" + day, have = await env.SUBS.get(key);
  if (have) return have;
  if (toMin(time) < PLAN.earliestWake) return null;
  await env.SUBS.put(key, time, { expirationTtl: TTL });
  return time;
}

// What the feed carries: { wake: "HH:MM" | null, blocks: [{ id, title, start, end }] }.
export async function planFor(env, { day, time, events, tasks }) {
  if (!env.SUBS) return null;
  const wake = await env.SUBS.get("wake:" + day);
  if (!wake) return { wake: null, blocks: [] };
  const key = "plan:" + day, queue = pick(tasks);
  const next = replan(await env.SUBS.get(key, "json"), queue, busyOf(events), toMin(time), toMin(wake));
  if (next.changed) await env.SUBS.put(key, JSON.stringify({ sig: next.sig, blocks: next.blocks }), { expirationTtl: TTL });
  const title = new Map(queue.map((t) => [t.id, t.title]));
  return { wake, blocks: next.blocks.map((b) => ({ id: b.id, title: title.get(b.id) || "", start: toTime(b.start), end: toTime(b.end) })) };
}
