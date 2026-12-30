# AGENTS.md

Context for agents working in this repo. Read `## Open` first.

## What this is

Gi's TV dashboard at tv.giannacrisha.com: one Cloudflare Worker (`src/index.js`) that serves `public/index.html` behind a TOTP sign-in and reads her calendar and Notion. Internal tool, so it follows giannacrisha.com's look (Onest, the peri/night/ivory/blush/peach palette in the page's `:root`).

## Wiring

- `src/index.js`: routes, calendar parsing, Tasks, Habit Log and Routine Log (read and write).
- `src/panels.js`: the Pipeline view's three panels and the Businesses view. Read-only, Notion API `2025-09-03`, data source ids from `wrangler.toml` (`APPLICATIONS_DB`, `OPPORTUNITIES_DB`, `AGENT_LOG_DB`, `BUSINESSES_DB`). Each panel is cached separately in the Cache API (fresh 5 min, served stale up to a day) and fails on its own.
- `src/push.js`: Moon Log nudges and the `/log` quick capture. `LOG_DB` there is the Moon Log, not the agent Log.
- `src/auth.js`: sign-in and the LoginGuard Durable Object.

## Rules

- No new services, no Claude API calls. Everything stays in this Worker.
- The Pipeline panels never write to Notion.
- TV first: 1280x720 frame, readable across a room, nothing that needs hover.
- No AI attribution in commits or code comments.

## Open

- Phone layout: fixed Home running off the right edge (a long event title in the Next pill stretched the column), tabs are now icons only (names in aria-label), Pipeline is TV only, long titles wrap. Checked with mock data at 393 and 320px; not yet deployed or checked on Gi's phone. (Claude, Dec 19)
- Businesses view (6th view, right of Pipeline) reads Task Tracker / Businesses (`BUSINESSES_DB`). New businesses are new Notion rows, no code. Optional live revenue: set the `STRIPE_SECRET_KEY` secret and a row's `Stripe tag`; payments need `metadata.business` set to that tag. Other live sources (TikTok, Instagram, YouTube, email list) go in `ADAPTERS` in `src/panels.js`, each behind its own key. Deployed Dec 14 (version bddcec51); Gi confirmed it loads with live Notion data. (Claude, Dec 14)
- Opportunities has no source yet. When Gi picks the database, paste its data source id into `OPPORTUNITIES_DB` in `wrangler.toml` and deploy. The panel reads the title, the first date column (one named like deadline/due/closes/apply wins) and the first URL column, newest created first, so no code change is needed. (Claude, Dec 13)
- Deployed Dec 14. If a Pipeline panel shows "Notion can't see this database", add the dashboard's Notion integration to that database (••• > Connections): Application Atlas, Agents > Log. (Claude, Dec 14)
- Not yet checked against live Notion data: the panels were tested with mocked API responses and rendered with mock rows, not against the real databases through the Worker. Check the Pipeline view on the TV after the first deploy. (Claude, Dec 13)
