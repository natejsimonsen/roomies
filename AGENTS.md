# AGENTS.md

Notes for coding agents working on Roomies. Read the README first for what the
app does.

## Shape of the code

- `server.js` is the whole backend: schema and migrations at the top, then
  helpers, then `routes` (a `'METHOD /path/:id'` map), then the HTTP server.
  Every write route returns the full `state()`; the client replaces its copy.
- `public/` is served as-is. No bundler, no framework, no npm runtime
  dependencies. Scripts are classic `<script>` tags that share one global
  scope, loaded in order: `app.js`, `game-library.js`, `games.js`,
  `history.js`, `meals.js`, `chores.js`. The later files use helpers from `app.js` (`$`,
  `api`, `act`, `who`, `toast`...) and `history.js` and `meals.js` use
  `dayStr`/`daysAgo` from `games.js`.
- `public/game-library.js` is plain data (`GAME_ICONS`, `GAME_LIBRARY`) read
  by both sides: the page loads it as a script, and `server.js` runs it in a
  `vm` context to give the model the icon names and hints. Keep it free of DOM
  code. A new icon needs only an entry there; `games.js` adds every icon to the
  sprite as `#gi-NAME`.
- Game icons: a new or renamed game gets a stand-in at once (`icon_by =
  'guess'`), then `queueIcon()` asks Ollama to pick from `GAME_ICONS` and sets
  `icon_by = 'ai'`. One picked by hand (`'you'`) is never overwritten. Games
  still on a guess are retried at startup.
- Grocery aisles work the same way: `placeAisle()` gives a new item the aisle
  it had last time, or a keyword guess (`AISLE_WORDS`), and `queueAisles()`
  batches guesses into one model call. `AISLES` in `server.js` is the list in
  store-walking order; the client gets the names as `S.aisles`. All model
  work runs one job at a time through `queueModel()`.
- Restock suggestions (`restock()`) come from checked-off groceries,
  cleared ones included: three separate trips make a rhythm. Meals
  (`meals` table) keep their ingredients as JSON; `POST /api/meals/shop`
  adds the ones not already on the list and sets `listed_at`, which an
  ingredient edit clears. Note reminders (`sendReminders()`) go to both
  phones once per `due_date` (`reminded_on`).
- Chores (`chores`, `chore_log`) are the one place data is per person:
  `owner` set means only that person ever sees it. `state(actor)` and
  `GET /api/history` filter on the asking person, and every chore route goes
  through `choreFor(id, actor)`. Keep that true for anything new that reads
  chores (and never add chore events to `NOTIFY`). Done/skip writes a
  `chore_log` row holding the previous due date and turn; undo is
  `DELETE /api/chore-log/:id` (latest only), which puts them back.
  `choreReminders()` pings once a day per chore (`reminded_on`) with ntfy
  action buttons that POST `/api/chores/:id/done` with `{ due }`, so a stale
  tap is a no-op. `/cal/<token>.ics` (`calendarFeed()`) is the only route
  meant to be reachable from outside the tailnet; tokens live in `settings`.
- Screens are `<section id="tab-NAME" class="tab">` switched by `showTab()`.
  Games, History, Shopping and Meals aren't in the tab bar; `MODE_HOME` in `app.js` says where
  their Done button goes back to.
- Each feature has its own CSS file on top of `style.css` (tokens, shared
  components): `form.css`, `desktop.css`, `games.css`, `scorer.css` (the
  full-screen scorer), `history.css`, `shop.css` (also restock), `meals.css`, `zelle.css`, `chores.css`.
- The app stops polling while any `<dialog>` is open, so a sheet never
  re-renders under someone's thumb. Anything a dialog needs to watch live
  fetches it itself (see `watchIcon()` in `games.js`).

## Rules

- **Never hard-delete.** Every user-facing table has `deleted_at`. Deletes go
  through `softDelete(actor, table, id)`; every read of live data filters
  `deleted_at IS NULL`. A new table that users can delete from needs the
  column, an entry in `SECTION`/`NOUN`/`DESCRIBE`, and the filter on its reads.
- **Log every write.** Routes receive `actor` (from the `x-person` header the
  client sends) and record the change with `log(...)` or `logRow(...)` into
  `events`. Summaries are written without a subject ("added the charge ...")
  because the client prefixes "You" or the person's name.
- **Undo means restore.** Undo buttons call `POST /api/restore`, never
  re-create the row.
- **Migrations are additive and run on startup**: `CREATE TABLE IF NOT
  EXISTS`, and `ALTER TABLE ... ADD COLUMN` guarded by a `pragma_table_info`
  check. Never drop or rewrite existing data.
- **People wording** goes through the helpers in `app.js`: `who(id)` gives
  "You"/"you" for whoever holds the phone and the name otherwise, `does(id,
  'owe')` gives "You owe" / "Hudson owes". Don't write names into UI strings
  directly.
- **Person colors** come from `data-person="1|2"` (`pnum(id)`), which sets
  `--who`, `--who-soft` and, in games, `--mark`. Use those, not raw colors.
- **Bump the service worker cache** (`CACHE` in `public/sw.js`) and add the
  file to `SHELL` whenever you add a CSS or JS file the page loads.

## Pitfalls we've hit

- **Basecoat owns generic class names.** `.chart` (forced flex and a 16:9
  box) broke a chart, and the action name `add` used as a class picked up the
  grocery form's `.add` layout. Prefix new classes (`lead-chart`, `cal-*`) and
  put enum-ish values in data attributes (`data-action="delete"`), not
  classes. When something lays out strangely, grep `public/vendor/basecoat.css`
  and `style.css` for the class.
- **The tap-five-times trigger** listens to every `pointerdown` but ignores
  dialogs and form controls, so fast grocery checking doesn't open Games.
  Keep it that way if you touch it.
- **Times**: SQLite `datetime('now')` is UTC (`"2026-12-02 17:07:00"`); parse
  with `+ 'Z'`. Calendar dates (`date`, `due_date`) are local `YYYY-MM-DD`
  strings; build them with `toLocaleDateString('en-CA')` and parse with
  `+ 'T12:00'` so time zones can't shift the day.

## Testing

There's no test suite. Check changes by running the app and looking at it.

- **Never test against the live database.** Run a throwaway server on another
  port with its own data and backup folders:

  ```sh
  PORT=3499 DATA_DIR=/tmp/roomies-test BACKUP_DIR=/tmp/roomies-test-bk npm start
  ```

  Seed it through the API (send an `x-person` header so history has an actor).
  To test a migration on real data, copy the database first with
  `sqlite3 data/roomies.db ".backup /tmp/roomies-test/roomies.db"`.
- `playwright` is a dev dependency. Launch with `chromium.launch({ channel:
  'chrome' })` to use the installed Chrome. Screenshot at phone widths (360,
  375, 393) in light and dark, and check for page errors.
- When pointing a browser at the live server just to look, block non-GET
  `/api/` requests so nothing gets written.
- `node --check` every JS file you touch.

## Running for real

The live server runs on the Mac mini on port 3456 as the LaunchAgent
`~/Library/LaunchAgents/dev.nate.roomies.plist` (starts at login, restarted if
it dies), reading `.env` and logging to `data/server.log`. It's reached through
`tailscale serve`; only `/cal` is public, through `tailscale funnel` on port 443
of a second, calendar-only Tailscale node, `roomies-cal` (userspace `tailscaled`
run by the LaunchAgent `dev.nate.roomies-cal-tailscale`, state and socket in
`~/.local/share/roomies-cal-tailscale`; pass `--socket=` to the `tailscale` CLI).
`CAL_URL` points there. The older funnel on the Mac's own name at `:8443/cal` is
kept so existing Apple subscriptions keep working. A Tailscale re-login wipes
serve/funnel config and can rename the node: re-run both if links go dead.
Restart it after changing `server.js` with
`launchctl kickstart -k gui/$(id -u)/dev.nate.roomies` (don't start a second
copy with `npm start`); changes under `public/` are picked up on reload. Back up
`data/roomies.db` with `sqlite3 ... ".backup ..."` before deploying a
migration.
