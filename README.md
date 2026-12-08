# Roomies

A small app for two roommates: a shared grocery list, who-owes-who charges, a
sticky-note board, the house Wi-Fi and address, and a hidden scoreboard for the
card games you play. Receipts are read by a vision model running on your own
machine, so nothing leaves your network.

It's one Node file and a folder of plain HTML, CSS and JS. No build step, no
npm dependencies at runtime, and a single SQLite database.

## What's in it

- **List.** Groceries for you, for your roommate, or shared. Check things off
  and they clear themselves after two days. The local model sorts each item
  into its store aisle, and **Shop by aisle** shows the whole list in walking
  order: produce together, then bakery, meat, dairy, and so on. Tap an item
  there to move it; anything you've bought before keeps its aisle.
  **Running low?** suggests things you buy on a rhythm (eggs every week,
  coffee every two weeks) once it's been about that long since the last time.
- **Meals.** Plan the next week's dinners and who's cooking, from the List
  tab. Type the ingredients, pick a meal you've made before, or let the local
  model suggest them; one tap puts whatever isn't already on the grocery list
  there, sorted by aisle.
- **Chores.** Things that come round again: water the plants every 5 days
  (counted from when you last did it), wash the sheets every Sunday, clean the
  bathroom every other Saturday, change the air filter every 3 months. Shared
  chores can be on either of you, on one of you, or take turns; **Just me**
  chores are private, and your roommate never sees them, not even in History.
  Tick one off and it moves to its next day (Undo puts it back), skip one
  you're away for, and see who's been doing the shared ones lately. Each chore
  can remind you at 9 AM the day it's due and nudge every morning it's overdue,
  with a **Done** button right in the notification. **Calendar** gives a
  house calendar (shared chores, plus planned dinners if you like) and a
  private one per person to subscribe to in Apple or Google Calendar.
- **Money.** Charge your roommate for something, split it in half, all of it,
  a custom amount, or item by item from a receipt. Mark charges paid one at a
  time or all at once. Rent and other bills can repeat weekly or monthly.
  **Pay with Zelle** shows what you owe and your roommate's Zelle email or
  phone to copy into your bank's app (Zelle has no link that opens a payment);
  "I sent it" clears the charges and notifies them.
- **Scan.** Take a photo of a receipt. A local model (via
  [Ollama](https://ollama.com)) reads it, groups the items, guesses which ones
  are shared staples, and checks things off the grocery list.
- **Notes.** A board of sticky notes. Give one a reminder date and both
  phones get a notification at 9 AM that day.
- **Home.** The address and Wi-Fi, one tap to copy, with a QR code guests can
  scan to join.
- **Games.** Tap five times quickly anywhere to open it. Pick from a library
  of about 150 card, board, dice and games-room games, or add your own; the
  local model gives each one an icon. Scoring is a full-screen counter: tap a
  side for +1, hold for +10, round by round (or type rounds into a sheet), with
  a "play to" target, a game clock and a rematch button. "Score a game" picks up
  the last game you played, and the dice button shuffles you a random one. Then
  see who's ahead today, this week, month or year, each game's all-time record,
  and a GitHub-style calendar of who won each day.
- **History.** Nothing is ever really deleted. A quiet link at the bottom of
  Home shows every change either of you has made, lets you restore anything
  removed, and downloads the whole database as JSON.

It's a home-screen web app (PWA) on iPhone, with a thin WebView wrapper for
Android in [`android/`](android).

## Running it

Needs **Node 22.5 or newer** (for the built-in `node:sqlite`).

```sh
npm start            # http://127.0.0.1:3456
```

The first time you open it, it asks for your names. Pick who's holding the
phone and it remembers.

Receipt scanning and game icons need Ollama running with a vision model:

```sh
ollama pull gemma4:12b
```

Everything else works without it.

### Settings

Set these in the environment, or in a `.env` file next to `server.js`
(git-ignored), which `npm start` reads.

| Variable | Default | |
|---|---|---|
| `PORT` | `3456` | |
| `HOST` | `127.0.0.1` | Localhost only by default; see below. |
| `DATA_DIR` | `./data` | The database and receipt photos. Git-ignored. |
| `BACKUP_DIR` | `~/RoomiesBackup` | Where the weekly snapshot goes. |
| `OLLAMA_URL` | `http://127.0.0.1:11434` | |
| `VISION_MODEL` | `gemma4:12b` | |
| `CAL_URL` | | Public address for calendar feeds, for Google Calendar. See below. |

### Getting it onto your phones

The server only listens on localhost. The intended way in is
[Tailscale](https://tailscale.com): `tailscale serve` gives it an HTTPS
address that only devices on your tailnet can reach, which is also what the
home-screen app and camera upload need.

```sh
tailscale serve --bg 3456
```

Then open `https://<your-machine>.<tailnet>.ts.net` on each phone and add it to
the home screen. There's no login; being on the tailnet is the access control.

### Android app

`android/` is a minimal WebView app that loads the server's page, so updating
the web app never needs a new APK. Point it at your own server when you build:

```sh
cd android
./gradlew assembleRelease -ProomiesUrl=https://your-machine.your-tailnet.ts.net
```

### Notifications

When one of you adds a note or pays by Zelle, the other gets a notification
through [ntfy](https://ntfy.sh), worded like the History screen ("Nate added
the note …"). `NOTIFY` in `server.js` lists which changes send one. Note
reminders go to both phones at `REMIND_HOUR` (9 AM) on the day.

To turn it on, open **Home → Notifications** on each phone. It links to the
ntfy app, subscribes to that person's topic (one tap on Android; copy and paste
on iPhone) and can send a test. The first time a phone opens it, the server
writes `data/ntfy.json` with a long random topic per person:

```json
{
  "server": "https://ntfy.sh",
  "click": "https://<your-machine>.<tailnet>.ts.net",
  "topics": { "1": "roomies-<random>", "2": "roomies-<random>" }
}
```

Topics on ntfy.sh are public to anyone who knows the name, which is why
they're random. `click` is what opens when you tap a notification. You can
point `server` at your own ntfy; the file is read on every send.

### Calendars

**Chores → Calendar** turns sync on and gives each phone two links: the house
calendar (shared chores) and that person's private one. They're long random
`/cal/….ics` addresses; **Make new links** retires the old ones. Turning sync
off empties every subscribed calendar rather than breaking it.

Apple Calendar fetches from your own devices, so it works over the tailnet as
is. Google Calendar fetches from Google's servers, which can't reach the
tailnet, so it needs the feeds (and only the feeds) on the public internet.
Tailscale Funnel can do that, leaving the app private. Google won't fetch
from a non-standard port like 8443, and Funnel makes a whole port public, so
give the feeds their own small Tailscale node whose port 443 serves only `/cal`:

```sh
D=~/.local/share/roomies-cal-tailscale; mkdir -p $D
tailscaled --tun=userspace-networking --statedir=$D --socket=$D/tailscaled.sock --port=0 &  # run it as a LaunchAgent for real
tailscale --socket=$D/tailscaled.sock up --hostname=roomies-cal   # approve it, and turn off key expiry
tailscale --socket=$D/tailscaled.sock funnel --bg --set-path /cal http://127.0.0.1:3456/cal
echo 'CAL_URL=https://roomies-cal.<tailnet>.ts.net' >> .env  # then restart the server
```

If you don't need Google, a Funnel on another port of the main machine is
simpler:
`tailscale funnel --bg --https=8443 --set-path /cal http://127.0.0.1:3456/cal`.

Calendar apps refresh on their own schedule: Apple about hourly, Google every
few hours.

## Backups

Once a week the server writes a snapshot to `BACKUP_DIR`: a copy of the
database (`roomies-YYYY-MM-DD.db`), the same data as readable JSON, and any new
receipt photos. It keeps the last 26 weeks.

To get it off the machine, share that folder with
[Syncthing](https://syncthing.net). Ours goes to a second box over Tailscale
only, with discovery and relays turned off, and the receiving side set to
receive-only so it can never change the originals.

## How it's built

- `server.js`: the HTTP server, SQLite schema and migrations, the JSON API,
  receipt scanning, the change log and weekly backups.
- `public/`: the app. `app.js` is the core (list, money, scan, notes, home);
  `games.js` and `history.js` are the two hidden screens. `game-library.js` is
  the game library and icon set, shared with the server. Styles are
  [Basecoat](https://basecoatui.com) (shadcn/ui as plain CSS) plus `style.css`
  for tokens and shared components.
- Clients poll `/api/version` every few seconds and re-fetch when anything
  changed, so both phones stay in sync without websockets.
