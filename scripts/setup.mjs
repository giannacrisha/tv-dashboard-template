#!/usr/bin/env node
// One-time setup for your own copy: creates the Notion databases, the Cloudflare
// Worker and its secrets, writes wrangler.toml and public/config.js, then deploys.
// Run it with `npm run setup`. Running it again is safe; it asks before replacing anything.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q, def = "") => (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim() || def;
const say = (s = "") => console.log(s);
const fail = (s) => { console.error(`\n${s}`); process.exit(1); };
const wrangler = (args, opts = {}) => spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", ...opts });
const idFrom = (s) => (s.replace(/-/g, "").match(/[0-9a-f]{32}/i) || [])[0];

async function notion(token, path, body) {
  const r = await fetch(`https://api.notion.com/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) fail(`Notion said: ${j.message || r.status}`);
  return j;
}

const title = (t) => [{ type: "text", text: { content: t } }];
const sources = { select: { options: [{ name: "TV", color: "purple" }, { name: "Notion", color: "gray" }] } };
const DATABASES = {
  tasks: { name: "Tasks", properties: {
    Task: { title: {} }, "✓": { checkbox: {} }, "Do Date": { date: {} }, Due: { date: {} }, "Completed On": { date: {} },
    Status: { select: { options: [{ name: "To do", color: "blue" }, { name: "💤 Someday", color: "gray" }] } },
  } },
  habits: { name: "Habit Log", properties: {
    Entry: { title: {} }, Date: { date: {} }, Habit: { select: { options: [] } }, Done: { checkbox: {} }, Source: sources,
  } },
  routines: { name: "Routine Log", properties: {
    Entry: { title: {} }, Date: { date: {} }, Routine: { select: { options: [{ name: "Morning", color: "yellow" }, { name: "Night", color: "purple" }] } },
    Step: { rich_text: {} }, Done: { checkbox: {} }, Source: sources,
  } },
};

say("\nTV dashboard setup. Press Enter to take the value in [brackets].\n");

// 1. Cloudflare login
if (wrangler(["whoami"]).stdout.includes("not authenticated")) {
  say("Opening Cloudflare in your browser so you can sign in (a free account is enough).");
  if (wrangler(["login"], { stdio: "inherit" }).status !== 0) fail("Cloudflare sign-in didn't finish. Run `npm run setup` again.");
}

// 2. About you
const worker = (await ask("Name for your Worker (part of its web address)", "tv-dashboard")).toLowerCase().replace(/[^a-z0-9-]/g, "-");
const name = await ask("Your first name, for the greeting", "friend");
// Abbreviations like EST resolve to fixed offsets with no daylight saving, so only
// accept region names such as America/New_York.
const zoneOf = (z) => { try { return new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone; } catch { return ""; } };
let timezone = "";
while (!timezone) {
  const z = await ask("Your timezone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  if (zoneOf(z) && (z.includes("/") || z.toUpperCase() === "UTC")) timezone = zoneOf(z);
  else say("  Use a region name like America/New_York or Europe/London, so daylight saving works.");
}
let lat = 40.713, lon = -74.006, placed = false;
while (!placed) {
  const city = await ask("Your city, for weather and sunrise (Enter to skip)");
  if (!city) { say("  Weather uses New York. Change location in public/config.js later."); break; }
  const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`)).json();
  const hit = g.results?.[0];
  if (!hit) { say("  Couldn't find that. Try a city name, like Jersey City."); continue; }
  const where = [hit.name, hit.admin1, hit.country].filter(Boolean).join(", ");
  if ((await ask(`  Found ${where}. Use it? (Y/n)`, "y")).toLowerCase().startsWith("y")) {
    lat = +hit.latitude.toFixed(3); lon = +hit.longitude.toFixed(3); placed = true;
  }
}

// 3. Calendar
say("\nCalendar: paste the secret iCal address of the calendar you want on the TV.");
say("  Google Calendar: Settings > your calendar > Integrate calendar > Secret address in iCal format.");
const ics = await ask("iCal address");
if (!/^https?:\/\//.test(ics)) fail("That doesn't look like a web address. Run `npm run setup` again.");

// 4. Notion
say("\nNotion: make an internal integration at https://www.notion.so/profile/integrations,");
say("  copy its secret, then open the Notion page you want the databases on and use");
say("  ••• > Connections > add your integration.");
const token = await ask("Integration secret");
const me = await notion(token, "users/me");
say(`  Connected as ${me.name || "your integration"}.`);
const pageUrl = await ask("Link to that Notion page");
const page = idFrom(pageUrl);
if (!page) fail("Couldn't find a page id in that link.");
const existing = await ask("Already have a tasks database with the same columns? Paste its link, or press Enter to create one");
const ids = {};
for (const [key, db] of Object.entries(DATABASES)) {
  if (key === "tasks" && existing) { ids.tasks = idFrom(existing) || fail("Couldn't find a database id in that link."); continue; }
  const made = await notion(token, "databases", { parent: { type: "page_id", page_id: page }, title: title(db.name), properties: db.properties });
  ids[key] = made.id.replace(/-/g, "");
  say(`  Created ${db.name}.`);
}

// 5. Cloudflare storage for login rate limits
let kv = existsSync("wrangler.toml") && (readFileSync("wrangler.toml", "utf8").match(/id = "([0-9a-f]{32})"/) || [])[1];
if (!kv || (await ask("\nMake a new KV namespace? (y/N)", "n")).toLowerCase() === "y") {
  const out = wrangler(["kv", "namespace", "create", `${worker}-kv`]);
  kv = (out.stdout.match(/[0-9a-f]{32}/) || [])[0];
  if (!kv) fail(`Couldn't create KV storage:\n${out.stdout}${out.stderr}`);
}

// 6. Files
writeFileSync("wrangler.toml", `name = "${worker}"
main = "src/index.js"
compatibility_date = "2026-11-01"

# The Worker runs before every asset so nothing is served without a login.
assets = { directory = "public", binding = "ASSETS", run_worker_first = true }
workers_dev = true
preview_urls = false
# Own domain on Cloudflare? Uncomment and edit:
# routes = [{ pattern = "tv.example.com", custom_domain = true }]

kv_namespaces = [{ binding = "KV", id = "${kv}" }]

[vars]
TIMEZONE = "${timezone}"
NOTION_DB = "${ids.tasks}"
HABITS_DB = "${ids.habits}"
ROUTINES_DB = "${ids.routines}"
`);
const cfg = readFileSync("public/config.js", "utf8")
  .replace(/location: \{[^}]*\}/, `location: { lat: ${lat}, lon: ${lon} }`)
  .replace(/name: "[^"]*"/, `name: ${JSON.stringify(name)}`);
writeFileSync("public/config.js", cfg);
say("\nWrote wrangler.toml and public/config.js.");

// 7. Deploy, then secrets
say("Deploying...");
const dep = wrangler(["deploy"]);
if (dep.status !== 0) fail(`Deploy failed:\n${dep.stdout}${dep.stderr}`);
const url = (dep.stdout.match(/https:\/\/\S+\.workers\.dev/) || [])[0];
const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", bytes = randomBytes(20);
let totp = "", bits = 0, val = 0;
for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { totp += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
const sec = wrangler(["secret", "bulk"], { input: JSON.stringify({ NOTION_TOKEN: token, ICS_URL: ics, TOTP_SECRET: totp }) });
if (sec.status !== 0) fail(`Couldn't save secrets:\n${sec.stdout}${sec.stderr}`);

say(`
Done. Your dashboard: ${url || "(see the deploy output above)"}

Sign-in: add this key to an authenticator app (Google Authenticator, 1Password, Authy),
choosing "enter a setup key" and a time-based code:
  ${totp}
Keep it private; anyone with it can open your dashboard. It isn't saved in any file.

Next: open the address on your TV (Fully Kiosk Browser on a Fire TV works well),
type a code from the app once, and it stays signed in for a year.
Change habits, routines and times in public/config.js, then run \`npm run deploy\`.
`);
rl.close();
