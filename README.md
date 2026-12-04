# TV Dashboard

A calm, glanceable dashboard for the TV in your room. It shows the time, weather, today's calendar and your Notion tasks, walks you through a morning and night routine, and tracks daily habits with streaks. Everything you check off on the TV syncs back to Notion.

Built for a Fire TV running Fully Kiosk Browser and a remote with arrows and OK, but any browser at 1280×720 or larger works.

## What you get

- **Home:** clock, weather, your next event, and the routine for this time of day. Morning runs from 5 am until it's done or 10 am. Night starts at 9 pm.
- **Day:** today's calendar and your Notion tasks for today and overdue ones. Check one off and it's marked done in Notion.
- **Month:** the calendar a month at a time.
- **Habits:** one row per habit with the last 7 days, your streak and a little confetti.
- **Sleep:** a dim clock for overnight. Press OK to wake it.

Left and right switch views, up and down move, OK checks things off.

## What you need

- A free [Cloudflare](https://dash.cloudflare.com/sign-up) account. The dashboard runs as a Cloudflare Worker, well within the free plan.
- A [Notion](https://www.notion.so) account.
- A calendar with a secret iCal address (Google Calendar, iCloud and Outlook all have one).
- [Node.js](https://nodejs.org) 18 or newer, and an authenticator app on your phone.

## Set it up

1. Click **Use this template** on GitHub to make your own copy (keep it private if you like), then clone it.
2. Install and run the setup:

   ```bash
   npm install
   npm run setup
   ```

   It signs you in to Cloudflare, asks for your name, city, calendar address and Notion details, creates three Notion databases (Tasks, Habit Log, Routine Log), deploys, and prints your dashboard's address and a sign-in key.
3. Add the sign-in key to your authenticator app as a time-based code.
4. Open the address on your TV and enter a code once. It stays signed in for a year.

Setup takes about ten minutes. Your Notion secret, calendar address and sign-in key are stored as encrypted Cloudflare secrets, never in the repo.

## Make it yours

Edit [`public/config.js`](public/config.js), then run `npm run deploy`. The TV picks up the change on its own within a few minutes.

- `habits`: name, label, icon (`gym`, `book`, `water`, `room`, `post`, `flame`) and color.
- `routines.morning` and `routines.night`: the steps, in order.
- `morningStart`, `morningEnd`, `nightStart`, `autoSleep`: when each part of the day begins, in minutes after midnight.
- `monthHide`: calendar events to leave off the month view.

Your timezone lives in `wrangler.toml` as `TIMEZONE`.

**Your own domain:** if a domain's DNS is on Cloudflare, uncomment the `routes` line in `wrangler.toml`, set your address (like `tv.example.com`) and deploy.

## Notion

The Worker reads and writes these columns, so keep their names:

| Database | Columns |
|---|---|
| Tasks | `Task` (title), `✓` (checkbox), `Do Date`, `Due`, `Completed On` (dates), `Status` (select; `💤 Someday` hides a task) |
| Habit Log | `Entry` (title), `Date`, `Habit` (select), `Done` (checkbox), `Source` (select) |
| Routine Log | `Entry` (title), `Date`, `Routine` (Morning or Night), `Step` (text), `Done`, `Source` |

The TV shows tasks that aren't checked and whose Do Date or Due is today or earlier. Calendar events titled `Task: something` show up in the task list too. You can add your own columns and views freely. To use a tasks database you already have, give it these columns and paste its link when setup asks.

## How it works

`src/index.js` is a Cloudflare Worker. It checks your sign-in, reads your calendar feed and Notion, and serves the page in `public/`. `src/auth.js` handles the authenticator-code login. The page is plain HTML and JavaScript with no build step.

## License

MIT
