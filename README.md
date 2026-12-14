# tv-dashboard

A dashboard for the TV in your room: your calendar, Notion tasks, morning and night routines, habit streaks and the weather, controlled with a TV remote.

[**Get started →**](#quickstart)

![License: MIT](https://img.shields.io/github/license/giannacrisha/tv-dashboard-template) ![Runs on Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-f38020) ![Node 18+](https://img.shields.io/badge/node-18%2B-339933)

---

![Home view: clock, weather, the morning routine and today's focus task](docs/home.png)

## Quickstart

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account, a [Notion](https://www.notion.so) account, a calendar with a secret iCal address (Google Calendar, iCloud and Outlook all have one), [Node.js](https://nodejs.org) 18 or newer, and an authenticator app on your phone.

1. Click **Use this template** at the top of this page, then clone your copy.

   ```bash
   git clone https://github.com/YOUR-NAME/YOUR-REPO.git && cd YOUR-REPO
   ```

2. In Notion, make an internal integration at [notion.so/profile/integrations](https://www.notion.so/profile/integrations) and copy its secret. Open the page you want the dashboard's databases on and add the integration under **••• > Connections**.

3. Install and run setup.

   ```bash
   npm install
   npm run setup
   ```

   Setup signs you in to Cloudflare, asks for your name, timezone, city, calendar address and Notion details, creates three Notion databases (Tasks, Habit Log, Routine Log), deploys, and prints this:

   ```
   Done. Your dashboard: https://tv-dashboard.your-account.workers.dev

   Sign-in: add this key to an authenticator app (Google Authenticator, 1Password, Authy),
   choosing "enter a setup key" and a time-based code:
     JBSWY3DPEHPK3PXP...
   ```

4. Add the key to your authenticator app, open the address on your TV and enter a code once.

That's it. The TV stays signed in for a year. Setup takes about ten minutes, most of it in Notion.

## Why it exists

A phone calendar is one more screen to unlock first thing in the morning and last thing at night. This puts the day on a screen you already look at: the next thing you have to leave for, the routine for this time of day, and whether you kept your habits, all readable from bed and checkable with the remote.

## How it works

```
TV browser  ──>  Cloudflare Worker  ──>  your calendar's iCal feed  (read)
                 (checks sign-in)   ──>  Notion: Tasks, Habit Log,  (read and write)
                                         Routine Log
TV browser  ──>  Open-Meteo  (weather, no key needed)
```

`src/index.js` is the Worker. It checks the sign-in cookie, reads your calendar and Notion, and serves the page in `public/`. `src/auth.js` handles the authenticator-code login and rate-limits wrong codes. `src/push.js` sends the optional nightly nudges. The page is plain HTML and JavaScript with no build step. When you tick something on the TV, the Worker writes it to Notion; when you tick it in Notion, the TV picks it up within five minutes.

Everything runs on Cloudflare's free plan. To stay under the free plan's limit on work per request, the Worker reads one day of calendar at a time, so the month view fills in over about half a minute after the page loads.

## Compared with

| | tv-dashboard | [DAKboard](https://dakboard.com) | [MagicMirror²](https://magicmirror.builders) |
|---|---|---|---|
| Where it runs | Your free Cloudflare account | DAKboard's service | A computer you keep running, often a Raspberry Pi |
| What the TV needs | A browser | A browser | A screen attached to that computer |
| Cost | Free | Free plan, paid plans for more | Free |
| How you customize it | Edit `public/config.js` | Web editor | Install and configure modules |

Pick this one if you keep your tasks in Notion and want to tick routines and habits from the couch.

## What you see

Left and right switch views, up and down move, OK checks things off.

| View | Shows |
|---|---|
| **Home** | Clock, weather, how long until you need to leave for your next event, and the routine for this time of day. Morning runs from 5 am until it's done or 10 am; night starts at 9 pm. |
| **Day** | Today's calendar on a timeline next to your Notion tasks for today and anything overdue. Ticking a task marks it done in Notion. |
| **Month** | The calendar a month at a time. |
| **Habits** | One row per habit with the last 7 days and your streak. |
| **Sleep** | A dim clock overnight. It turns on by itself at 1 am; press OK to wake it. |

**On a phone** the same four views stack into one column with tabs at the bottom, and you tap instead of using the remote. Open the address on your phone and sign in with a code. Add `?tv` or `?phone` to the address to force a layout.

![Day view: timeline of today's events beside the task list](docs/day.png)

![Habits view: four habits with a week of dots and streak counts](docs/habits.png)

## Make it yours

Edit [`public/config.js`](public/config.js), then run `npm run deploy`. The TV reloads on its own within a few minutes.

| Setting | What it does |
|---|---|
| `name` | The name in the greeting. |
| `location` | Latitude and longitude for weather and sunrise. |
| `habits` | Name, label, icon (`gym`, `book`, `water`, `room`, `post`, `flame`) and color for each habit. |
| `routines.morning`, `routines.night` | The steps, in order. |
| `morningStart`, `morningEnd`, `nightStart`, `autoSleep` | When each part of the day begins, in minutes after midnight. |
| `leaveBufferMin` | Minutes of warning before you need to leave for an event. |
| `monthHide` | A pattern for calendar events to leave off the month view. |

Your timezone is `TIMEZONE` in `wrangler.toml`.

**Your own domain:** if the domain's DNS is on Cloudflare, uncomment the `routes` line in `wrangler.toml`, set your address (like `tv.example.com`) and deploy.

**Fire TV:** [Fully Kiosk Browser](https://www.fully-kiosk.com) keeps the page full screen and awake. Set its start URL to your dashboard's address.

## Notion

The Worker reads and writes these columns, so keep their names. You can add your own columns and views.

| Database | Columns |
|---|---|
| Tasks | `Task` (title), `✓` (checkbox), `Do Date`, `Due`, `Completed On` (dates), `Status` (select; `💤 Someday` hides a task) |
| Habit Log | `Entry` (title), `Date`, `Habit` (select), `Done` (checkbox), `Source` (select) |
| Routine Log | `Entry` (title), `Date`, `Routine` (Morning or Night), `Step` (text), `Done`, `Source` |

The TV shows tasks that aren't checked and whose Do Date or Due is today or earlier. Calendar events titled `Task: something` show up in the task list too. To use a tasks database you already have, give it these columns and paste its link when setup asks.

Your Notion secret, calendar address and sign-in key are stored as encrypted Cloudflare secrets, never in the repo.

## Pipeline view (optional)

A fifth view (arrow right past Habits) reads three more Notion data sources, read-only: application deadlines in the next 21 days plus a count of everything still to apply, newest opportunities, and the last 7 days of an agent activity log. Set `APPLICATIONS_DB`, `OPPORTUNITIES_DB` and `AGENT_LOG_DB` in `wrangler.toml` to data source ids and add your integration to each database. A panel whose source is missing or unreachable shows a one-line note; the others still load. The Worker caches each panel for 5 minutes (`src/panels.js`).

## Businesses view (optional)

A sixth view (arrow right past Pipeline) shows every business you're running: revenue this month and to date, reach, testimonials across the top, then one card per business with its stage, revenue, reach, users, testimonials and next milestone. It reads one Notion data source, read-only, one row per business, so adding a business means adding a row. Set `BUSINESSES_DB` in `wrangler.toml` and add your integration to that database.

| Column | Type |
|---|---|
| `Business` | title |
| `Status` | select: Idea, Building, Pre-launch, Live, Paused, Stopped (Stopped is left off) |
| `One line`, `Reach from`, `Next milestone`, `Stripe tag` | text |
| `Revenue MTD`, `Revenue total`, `Reach`, `Users`, `Testimonials` | number |
| `Milestone date` | date |
| `Link` | url |

**Live revenue from Stripe:** run `npx wrangler secret put STRIPE_SECRET_KEY` with a restricted key that can read PaymentIntents, and put a tag like `founder-pack` in the row's `Stripe tag`. Payments with `metadata.business` set to that tag replace the row's revenue numbers. Without the key, Notion's numbers show.

## Nightly log nudges (optional)

If you keep a nightly journal in Notion, the phone version can nudge you to write it: at 10 pm with the moon phase, then at 1 am and 9:40 am only if the night still has no entry. Nothing is sent once the entry exists.

1. Add your integration to the journal database (**••• > Connections**). It needs a `Date` column.
2. In `wrangler.toml`, under `[vars]`, set `LOG_DB` to the journal's data source id and `LOG_URL` to the page a tap should open, and add the cron:

   ```toml
   [triggers]
   crons = ["0,40 * * * *"]
   ```

3. Run these, then deploy. If the first one doesn't add a `[[kv_namespaces]]` block to `wrangler.toml`, paste in the one it prints.

   ```bash
   npx wrangler kv namespace create SUBS --binding SUBS --update-config
   npm run push-keys
   npx wrangler secret put VAPID_SUBJECT       # mailto: and your email
   npx wrangler secret put PUSH_ADMIN_SECRET   # any long random value, for testing
   ```

4. On an iPhone, open the dashboard in Safari, choose **Share > Add to Home Screen**, open it from the home screen, sign in, and tap **turn on moon log nudges** in the popup.

**Quick capture:** open the dashboard with `?view=desktop` for the column layout with a Moon Log box. It posts to `/log`, which files the text under that night's date (before 5 am counts as the night before). Set its token with `npx wrangler secret put LOG_TOKEN`; the box asks for it once.

To send a test right away: `curl -X POST -H "Authorization: Bearer YOUR_PUSH_ADMIN_SECRET" https://your-dashboard/api/push/test`

## Security

- Every page and the API need a sign-in. The TV signs in once with a code from your authenticator app and stays signed in for a year.
- Wrong codes are capped at 5 an hour and 20 a day, and each code works only once. A right code clears the count. Anyone can use up those tries and stop new sign-ins for the day, but they can't get in, and devices already signed in keep working.
- Everything is served over HTTPS, and other sites can't embed the dashboard. The one exception is Übersicht's local widget server (`http://127.0.0.1:41416`), so a desktop widget can show it.
- Your weather location is stored to about 1 km.

**Sign out every device** (a lost TV, a shared link): run `npx wrangler secret put SESSION_SECRET` and paste any new long random value, such as the output of `openssl rand -hex 32`. Your authenticator app keeps working; each device signs in again with a code.

## What this does not do

- Read more than one calendar. Combine calendars into one in Google Calendar or iCloud first.
- Add or edit calendar events. The calendar is read-only.
- Use a task app other than Notion.
- Give each person their own view. Anyone with a code from your key sees the same dashboard.

## Contributing

Found a bug? [Open an issue](https://github.com/giannacrisha/tv-dashboard-template/issues).

## License

[MIT](LICENSE)

## Credits

Weather from [Open-Meteo](https://open-meteo.com). Calendar parsing by [ical.js](https://github.com/kewisch/ical.js).
