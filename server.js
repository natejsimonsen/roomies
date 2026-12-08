// Roomies: shared expenses + grocery list. Zero dependencies (Node 22+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3456);
// Localhost only: phones reach it through `tailscale serve` (HTTPS, tailnet-only).
const HOST = process.env.HOST || '127.0.0.1';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const VISION_MODEL = process.env.VISION_MODEL || 'gemma4:12b';
// House DJ (~/Code/share-er) on the Beelink. A LAN address, so guests on the Wi-Fi can scan in too.
const HOUSEDJ_URL = process.env.HOUSEDJ_URL || 'http://192.168.1.243:8787/';
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const RECEIPTS = path.join(DATA, 'receipts');
const PUBLIC = path.join(__dirname, 'public');
fs.mkdirSync(RECEIPTS, { recursive: true });

const db = new DatabaseSync(path.join(DATA, 'roomies.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS people (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    paid_by INTEGER NOT NULL REFERENCES people(id),
    -- JSON {personId: cents}; how much of the amount each person is responsible for
    shares TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'expense', -- 'expense' | 'settle'
    date TEXT NOT NULL,
    receipt TEXT,
    items TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS groceries (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    qty TEXT,
    added_by INTEGER REFERENCES people(id),
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_at TEXT
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    body TEXT NOT NULL DEFAULT '',
    updated_by INTEGER REFERENCES people(id),
    updated_at TEXT
  );
  INSERT OR IGNORE INTO notes (id) VALUES (1);
  -- Household info both roommates need at a glance. Stored in plaintext on purpose: it's shown in full.
  CREATE TABLE IF NOT EXISTS house (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    address TEXT NOT NULL DEFAULT '',
    wifi_ssid TEXT NOT NULL DEFAULT '',
    wifi_password TEXT NOT NULL DEFAULT '',
    wifi_security TEXT NOT NULL DEFAULT 'WPA'
  );
  INSERT OR IGNORE INTO house (id) VALUES (1);
  -- The notes board: individual sticky notes, optionally with a day to be reminded on.
  CREATE TABLE IF NOT EXISTS stickies (
    id INTEGER PRIMARY KEY,
    body TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT 'yellow',
    author INTEGER REFERENCES people(id),
    due_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS recurring (
    id INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    paid_by INTEGER NOT NULL REFERENCES people(id),
    shares TEXT NOT NULL,
    frequency TEXT NOT NULL, -- 'weekly' | 'monthly'
    day INTEGER NOT NULL,    -- day of month the bill lands on (monthly)
    next_date TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// Games mode: card games you keep score in, and every play of them.
db.exec(`
  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    scoring TEXT NOT NULL DEFAULT 'points', -- 'points' | 'win' (just tap who won)
    low_wins INTEGER NOT NULL DEFAULT 0,    -- golf, hearts: fewest points wins
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS plays (
    id INTEGER PRIMARY KEY,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    winner INTEGER REFERENCES people(id), -- NULL is a tie
    rounds TEXT,                          -- JSON [{personId: points}], points games only
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// Game icons (picked by the local model), a "play to" target, and how long a play took.
for (const [t, col, type] of [['games', 'icon', 'TEXT'], ['games', 'icon_by', 'TEXT'], ['games', 'target', 'INTEGER NOT NULL DEFAULT 0'], ['plays', 'duration', 'INTEGER']])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = ?`).get(col))
    db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${type}`);
// Deletes only mark a row; the History screen can bring it back.
for (const t of ['expenses', 'recurring', 'groceries', 'stickies', 'games', 'plays'])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'deleted_at'`).get())
    db.exec(`ALTER TABLE ${t} ADD COLUMN deleted_at TEXT`);
// Append-only log of every change: who, what, and a copy of the row at the time.
db.exec(`
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    person INTEGER REFERENCES people(id),
    section TEXT NOT NULL, -- money | list | notes | home | games
    action TEXT NOT NULL,  -- add | edit | delete | restore | paid | unpaid | done | undone
    summary TEXT NOT NULL,
    ref_table TEXT,
    ref_id INTEGER,
    data TEXT
  );
`);
if (!db.prepare("SELECT 1 FROM pragma_table_info('expenses') WHERE name = 'recurring_id'").get())
  db.exec('ALTER TABLE expenses ADD COLUMN recurring_id INTEGER');
// A charge stays outstanding until someone marks it paid; only outstanding charges count toward the balance.
if (!db.prepare("SELECT 1 FROM pragma_table_info('expenses') WHERE name = 'paid_at'").get()) {
  db.exec('ALTER TABLE expenses ADD COLUMN paid_at TEXT');
  db.exec("UPDATE expenses SET paid_at = created_at WHERE kind = 'settle'"); // old-style settlements
}
// The old single shared notepad becomes the first sticky note.
if (!db.prepare('SELECT COUNT(*) n FROM stickies').get().n) {
  const old = db.prepare('SELECT body, updated_by FROM notes WHERE id = 1').get();
  if (old?.body.trim()) db.prepare('INSERT INTO stickies (body, author) VALUES (?, ?)').run(old.body.trim(), old.updated_by);
}
const STICKY_COLORS = ['yellow', 'pink', 'blue', 'green', 'orange', 'purple'];
// Who wants the item: a person id, or NULL for "both of us".
if (!db.prepare("SELECT 1 FROM pragma_table_info('groceries') WHERE name = 'for_person'").get())
  db.exec('ALTER TABLE groceries ADD COLUMN for_person INTEGER REFERENCES people(id)');
// Which store section an item is in, and who put it there: 'guess' (keywords), 'ai' (the local model) or 'you'.
for (const col of ['aisle', 'aisle_by'])
  if (!db.prepare('SELECT 1 FROM pragma_table_info(\'groceries\') WHERE name = ?').get(col))
    db.exec(`ALTER TABLE groceries ADD COLUMN ${col} TEXT`);
// Meal planning: what's for dinner on a day, who's cooking, and what it needs from the store.
// Things you buy on a rhythm can be skipped for a while from the List ("Not now").
db.exec(`
  CREATE TABLE IF NOT EXISTS meals (
    id INTEGER PRIMARY KEY,
    date TEXT NOT NULL,
    name TEXT NOT NULL,
    ingredients TEXT NOT NULL DEFAULT '[]', -- JSON ["Tortillas", "Ground beef", ...]
    cook INTEGER REFERENCES people(id),     -- NULL is both of you
    listed_at TEXT,                          -- when its ingredients went on the grocery list
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS restock_skips (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    until TEXT NOT NULL
  );
`);
// Chores: things that come round again (water the plants, wash the sheets). Shared ones both of you
// see; a personal one (owner set) only its owner ever sees, here, in History and on their calendar.
// chore_log is every time one was done or skipped, with what it undoes back to.
db.exec(`
  CREATE TABLE IF NOT EXISTS chores (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    owner INTEGER REFERENCES people(id),    -- personal: only this person sees it; NULL is shared
    assignee INTEGER REFERENCES people(id), -- shared: whose job (whose turn, when rotating); NULL is either of you
    rotate INTEGER NOT NULL DEFAULT 0,      -- shared: the turn passes to the other person each time it's done
    repeat TEXT NOT NULL DEFAULT 'days',    -- days (counted from when it's done) | weekly | monthly | once
    every INTEGER NOT NULL DEFAULT 7,       -- every N days / weeks / months
    weekdays TEXT NOT NULL DEFAULT '',      -- weekly: '0,3' (Sunday is 0)
    anchor TEXT NOT NULL,                   -- weekly and monthly schedules count from this day
    due_date TEXT,                          -- next time it's due; NULL once a one-off is done
    remind_due INTEGER NOT NULL DEFAULT 1,
    remind_overdue INTEGER NOT NULL DEFAULT 0,
    reminded_on TEXT,
    created_by INTEGER REFERENCES people(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS chore_log (
    id INTEGER PRIMARY KEY,
    chore_id INTEGER NOT NULL REFERENCES chores(id),
    person INTEGER REFERENCES people(id),
    skipped INTEGER NOT NULL DEFAULT 0,
    date TEXT NOT NULL,                     -- the day it was done
    prev_due TEXT,                          -- undo puts these back
    prev_assignee INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);
// The day a note's reminder went out (so it goes out once), and where each person takes Zelle.
for (const [t, col] of [['stickies', 'reminded_on'], ['people', 'zelle']])
  if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = ?`).get(col))
    db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} TEXT`);
if (db.prepare('SELECT COUNT(*) n FROM people').get().n === 0) {
  const ins = db.prepare('INSERT INTO people (id, name) VALUES (?, ?)');
  ins.run(1, 'Nate');
  ins.run(2, 'Roommate');
}

// Bumped on every write so clients can cheaply poll for changes.
let version = Date.now();
const bump = () => { version++; };

const people = () => db.prepare('SELECT id, name, zelle FROM people ORDER BY id').all();

function balances() {
  const ps = people();
  const net = Object.fromEntries(ps.map(p => [p.id, 0])); // + means others owe them
  for (const e of db.prepare('SELECT amount_cents, paid_by, shares FROM expenses WHERE paid_at IS NULL AND deleted_at IS NULL').all()) {
    net[e.paid_by] += e.amount_cents;
    for (const [pid, cents] of Object.entries(JSON.parse(e.shares))) net[pid] -= cents;
  }
  return net;
}

function evenShares(amount, ids) {
  const base = Math.floor(amount / ids.length);
  let rem = amount - base * ids.length;
  return Object.fromEntries(ids.map(id => [id, base + (rem-- > 0 ? 1 : 0)]));
}

const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');

function advance(dateStr, frequency, day) {
  const d = new Date(dateStr + 'T12:00');
  if (frequency === 'weekly') { d.setDate(d.getDate() + 7); return localDate(d); }
  // Monthly: keep the original day, clamped for short months (31st -> Feb 28th -> Mar 31st).
  const y = d.getFullYear(), m = d.getMonth() + 1;
  const last = new Date(y, m + 1, 0).getDate();
  return localDate(new Date(y, m, Math.min(day, last), 12));
}

// Turn every recurring bill that has come due into a real expense.
function materializeRecurring() {
  const today = localDate();
  const due = db.prepare('SELECT * FROM recurring WHERE next_date <= ? AND deleted_at IS NULL').all(today);
  if (!due.length) return;
  const ins = db.prepare(`INSERT INTO expenses (description, amount_cents, paid_by, shares, date, recurring_id)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const upd = db.prepare('UPDATE recurring SET next_date = ? WHERE id = ?');
  const note = db.prepare("INSERT INTO events (section, action, summary, ref_table, ref_id, data) VALUES ('money', 'add', ?, 'expenses', ?, ?)");
  for (const r of due) {
    let next = r.next_date;
    while (next <= today) {
      const { lastInsertRowid } = ins.run(r.description, r.amount_cents, r.paid_by, r.shares, next, r.id);
      note.run(`"${r.description}" came due: $${(r.amount_cents / 100).toFixed(2)}, paid by ${people().find(p => p.id === r.paid_by)?.name}`,
        Number(lastInsertRowid), JSON.stringify({ ...r, date: next }));
      next = advance(next, r.frequency, r.day);
    }
    upd.run(next, r.id);
  }
  bump();
}
materializeRecurring();
setInterval(materializeRecurring, 60 * 60 * 1000);

function sharesFor(body, amount) {
  if (body.split === 'custom' && body.shares) {
    const shares = Object.fromEntries(Object.entries(body.shares).map(([k, v]) => [k, cents(v)]));
    const sum = Object.values(shares).reduce((a, b) => a + b, 0);
    if (sum !== amount) throw Object.assign(new Error(`Shares add up to $${(sum / 100).toFixed(2)}, not $${(amount / 100).toFixed(2)}`), { code: 400 });
    return shares;
  }
  if (body.split && body.split !== 'even') return { [body.split]: amount }; // entirely for one person
  return evenShares(amount, people().map(p => p.id));
}

// All-time numbers per game (state's plays only reach back a year).
function gameStats() {
  const out = {};
  for (const p of db.prepare(`SELECT p.game_id, p.date, p.winner, p.rounds, p.duration, g.low_wins FROM plays p
      JOIN games g ON g.id = p.game_id WHERE p.deleted_at IS NULL`).all()) {
    const s = out[p.game_id] ??= { n: 0, wins: {}, ties: 0, last: null, best: {}, secs: 0, timed: 0 };
    s.n++;
    if (p.winner == null) s.ties++; else s.wins[p.winner] = (s.wins[p.winner] || 0) + 1;
    if (!s.last || p.date > s.last) s.last = p.date;
    if (p.duration) { s.secs += p.duration; s.timed++; }
    if (!p.rounds) continue;
    const totals = {};
    for (const r of JSON.parse(p.rounds)) for (const [id, v] of Object.entries(r)) totals[id] = (totals[id] || 0) + Number(v);
    for (const [id, v] of Object.entries(totals))
      if (!(id in s.best) || (p.low_wins ? v < s.best[id] : v > s.best[id])) s.best[id] = v;
  }
  return out;
}

// Things you buy on a rhythm: bought on at least three separate trips, and it's been about as long as
// usual since the last one. Cleared items still count (clearing the list doesn't un-buy anything).
const dayDiff = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5);
function restock() {
  const today = localDate();
  const buys = Map.groupBy(db.prepare(`SELECT name, for_person, date(done_at, 'localtime') day FROM groceries
    WHERE done = 1 AND done_at IS NOT NULL ORDER BY done_at`).all(), b => b.name.trim().toLowerCase());
  const open = new Set(db.prepare('SELECT name FROM groceries WHERE done = 0 AND deleted_at IS NULL').all().map(g => g.name.trim().toLowerCase()));
  const skipped = new Set(db.prepare('SELECT name FROM restock_skips WHERE until > ?').all(today).map(s => s.name.toLowerCase()));
  const out = [];
  for (const [key, bs] of buys) {
    if (open.has(key) || skipped.has(key)) continue;
    // One trip per few days: checking off "milk" twice in one shop isn't a rhythm.
    const trips = [];
    for (const b of bs) if (!trips.length || dayDiff(trips.at(-1), b.day) > 2) trips.push(b.day);
    if (trips.length < 3) continue;
    const gaps = trips.slice(1).map((d, i) => dayDiff(trips[i], d)).sort((a, b) => a - b);
    const every = gaps[Math.floor(gaps.length / 2)];
    const since = dayDiff(trips.at(-1), today);
    // Not due yet, or so long ago you've probably stopped buying it.
    if (since < every * 0.9 || since > every * 3 + 7) continue;
    const last = bs.at(-1);
    out.push({ name: last.name, for_person: last.for_person, every, since });
  }
  return out.sort((a, b) => b.since / b.every - a.since / a.every).slice(0, 6);
}
const restockEvery = name => restock().find(r => r.name.toLowerCase() === String(name).trim().toLowerCase())?.every;

// actor: who's asking. Their own personal chores come along; the other person's never do.
function state(actor) {
  materializeRecurring();
  const mine = actor ?? -1;
  return {
    version,
    people: people(),
    balances: balances(),
    expenses: db.prepare('SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY paid_at IS NOT NULL, date DESC, id DESC LIMIT 300').all()
      .map(e => ({ ...e, shares: JSON.parse(e.shares), items: e.items ? JSON.parse(e.items) : null })),
    groceries: db.prepare(`SELECT * FROM groceries
      WHERE deleted_at IS NULL AND (done = 0 OR done_at > datetime('now', '-2 days'))
      ORDER BY done, id DESC`).all(),
    notes: db.prepare('SELECT body, updated_by, updated_at FROM notes WHERE id = 1').get(),
    stickies: db.prepare(`SELECT * FROM stickies WHERE deleted_at IS NULL ORDER BY due_date IS NULL, due_date, updated_at DESC`).all(),
    housedj_url: HOUSEDJ_URL,
    house: db.prepare('SELECT address, wifi_ssid, wifi_password, wifi_security FROM house WHERE id = 1').get(),
    recurring: db.prepare('SELECT * FROM recurring WHERE deleted_at IS NULL ORDER BY next_date').all().map(r => ({ ...r, shares: JSON.parse(r.shares) })),
    games: db.prepare('SELECT * FROM games WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE').all(),
    game_stats: gameStats(),
    // A year back covers every range the games overview shows.
    plays: db.prepare("SELECT * FROM plays WHERE deleted_at IS NULL AND date >= date('now', 'localtime', '-366 days') ORDER BY date DESC, id DESC").all()
      .map(p => ({ ...p, rounds: p.rounds ? JSON.parse(p.rounds) : null })),
    aisles: AISLES.map(([name]) => name),
    restock: restock(),
    // The last month and everything planned ahead.
    meals: db.prepare("SELECT * FROM meals WHERE deleted_at IS NULL AND date >= date('now', 'localtime', '-30 days') ORDER BY date, id").all()
      .map(m => ({ ...m, ingredients: JSON.parse(m.ingredients) })),
    // Every meal you've planned before, latest ingredients first, to plan it again in one tap.
    meal_book: db.prepare(`SELECT name, ingredients FROM meals WHERE deleted_at IS NULL AND id IN
        (SELECT MAX(id) FROM meals WHERE deleted_at IS NULL GROUP BY name COLLATE NOCASE) ORDER BY id DESC LIMIT 200`).all()
      .map(m => ({ ...m, ingredients: JSON.parse(m.ingredients) })),
    chores: db.prepare(`SELECT * FROM chores WHERE deleted_at IS NULL AND (owner IS NULL OR owner = ?)
      ORDER BY due_date IS NULL, due_date, name COLLATE NOCASE`).all(mine),
    // Half a year of who did what, for "last done" and who's been pulling their weight.
    chore_log: db.prepare(`SELECT l.* FROM chore_log l JOIN chores c ON c.id = l.chore_id
      WHERE l.deleted_at IS NULL AND c.deleted_at IS NULL AND (c.owner IS NULL OR c.owner = ?)
        AND l.date >= date('now', 'localtime', '-183 days') ORDER BY l.id DESC`).all(mine),
    model: VISION_MODEL,
  };
}

// ---------- receipt scanning via local Ollama ----------
const RECEIPT_SCHEMA = {
  type: 'object',
  properties: {
    merchant: { type: 'string' },
    date: { type: 'string', description: 'YYYY-MM-DD, empty if unknown' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, price: { type: 'number' } },
        required: ['name', 'price'],
      },
    },
    subtotal: { type: 'number' },
    tax: { type: 'number' },
    total: { type: 'number' },
  },
  required: ['merchant', 'date', 'items', 'subtotal', 'tax', 'total'],
};

async function ollama(message, extra = {}) {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({
      model: VISION_MODEL, stream: false, think: false, keep_alive: '15m',
      options: { temperature: 0 }, messages: [{ role: 'user', ...message }], ...extra,
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  return (await res.json()).message.content;
}

const round2 = n => Math.round(n * 100) / 100;

// ---------- game icons, picked by the local model ----------
// public/game-library.js is plain data the page also loads; read it here for the icon list.
const { GAME_ICONS, GAME_LIBRARY } = (() => {
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'game-library.js'), 'utf8') + ';this.GAME_ICONS = GAME_ICONS; this.GAME_LIBRARY = GAME_LIBRARY;', ctx);
  return ctx;
})();
// A name that's there and not already one of your games (keeping a game's own name is fine).
function gameName(body, before) {
  const n = String(body.name ?? '').trim();
  if (!n) throw Object.assign(new Error('Give the game a name'), { code: 400 });
  if (n.toLowerCase() !== before?.name.toLowerCase() && db.prepare('SELECT 1 FROM games WHERE deleted_at IS NULL AND name = ? COLLATE NOCASE').get(n))
    throw Object.assign(new Error(`You already have ${n}`), { code: 400 });
  return n;
}
const libraryGame = name => GAME_LIBRARY.find(l => l[0].toLowerCase() === String(name).trim().toLowerCase());
// Shown at once while the model thinks: the library's icon, an icon whose name is in the title, or a hand of cards.
function guessIcon(name) {
  const words = String(name).toLowerCase().match(/[a-z]+/g) || [];
  return libraryGame(name)?.[5] || Object.keys(GAME_ICONS).find(k => words.some(w => w === k || w === k + 's')) || 'cards';
}
async function pickIcon(id) {
  const g = row('games', id);
  if (!g || g.deleted_at || g.icon_by === 'you') return;
  const lib = libraryGame(g.name);
  const t = Date.now();
  const reply = await ollama({
    content: `You're choosing an icon for the game "${g.name}"${lib ? ` (${lib[1].toLowerCase()} game: ${lib[6]})` : ''} in a minimalist scoreboard app. `
      + `Pick the one icon that best captures what the game is about: its name, theme or what it feels like to play. Prefer a specific, evocative match over a generic card icon.\n\n`
      + Object.entries(GAME_ICONS).map(([k, [hint]]) => `${k}: ${hint}`).join('\n'),
  }, { format: { type: 'object', properties: { icon: { type: 'string', enum: Object.keys(GAME_ICONS) } }, required: ['icon'] } });
  // The model sometimes trails extra text after the JSON; the icon name is all we need.
  const out = { icon: reply.match(/"icon"\s*:\s*"([a-z-]+)"/)?.[1] };
  const now = row('games', id);
  // Someone picked one by hand or renamed it while the model was thinking.
  if (!now || now.deleted_at || now.icon_by === 'you' || now.name !== g.name || !GAME_ICONS[out.icon]) return;
  db.prepare("UPDATE games SET icon = ?, icon_by = 'ai' WHERE id = ?").run(out.icon, id);
  console.log(`icon for ${g.name}: ${out.icon} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  if (out.icon !== now.icon) log(null, 'games', 'edit', `picked the ${out.icon} icon for ${DESCRIBE.games(now)}`, { table: 'games', id, data: { before: now } });
  bump();
}
// One at a time, behind any receipt scan already using the model.
let modelQueue = Promise.resolve();
const queueModel = (what, fn) => { modelQueue = modelQueue.then(fn).catch(err => console.error(what, err.message)); };
const queueIcon = id => queueModel('icon', () => pickIcon(id));

// ---------- grocery aisles: the list sorted the way you walk a store ----------
// In walking order. The hints are for the model.
const AISLES = [
  ['Produce', 'fresh fruit, vegetables, salad, fresh herbs, potatoes, onions, garlic, tofu'],
  ['Bakery', 'bread, bagels, tortillas, buns, muffins, cakes'],
  ['Deli', 'sliced meats and cheeses, rotisserie chicken, hummus, prepared food'],
  ['Meat & seafood', 'raw meat, chicken, fish, shrimp, sausage, bacon'],
  ['Dairy & eggs', 'milk, cheese, yogurt, butter, eggs, cream, oat and other plant milks'],
  ['Frozen', 'ice cream, frozen meals, frozen vegetables and fruit, pizza, ice'],
  ['Pantry', 'pasta, rice, beans, canned goods, soup, sauces, condiments, oil, vinegar, cereal, oats, peanut butter, jam, honey, coffee, tea'],
  ['Baking & spices', 'flour, sugar, baking soda, yeast, chocolate chips, salt, pepper, dried spices and seasonings, vanilla'],
  ['Snacks', 'chips, crackers, cookies, candy, nuts, popcorn, granola bars'],
  ['Drinks', 'water, soda, juice, sparkling water, energy drinks'],
  ['Alcohol', 'beer, wine, liquor, hard seltzer'],
  ['Household', 'cleaning supplies, paper towels, toilet paper, trash bags, dish soap, laundry, batteries, light bulbs, pet food'],
  ['Personal care', 'shampoo, soap, toothpaste, deodorant, razors, medicine, vitamins'],
  ['Other', 'anything that fits nowhere else'],
];
const AISLE_NAMES = AISLES.map(([n]) => n);
// Shown at once while the model thinks. Order matters: "ice cream" is Frozen before "cream" is Dairy.
const AISLE_WORDS = [
  ['Frozen', /\bfrozen|ice cream|popsicle|\bice\b/],
  ['Alcohol', /\bbeers?\b|\bwine|vodka|whiske?y|\bgin\b|\brum\b|tequila|seltzer|\bipa\b/],
  ['Baking & spices', /flour|sugar|baking|yeast|vanilla|cinnamon|paprika|cumin|oregano|spice|seasoning|\bsalt\b|black pepper|peppercorn|chocolate chips/],
  ['Dairy & eggs', /milk|cheese|yogh?urt|(?<!(peanut|almond|apple) )butter(?! ?nut)|\beggs?\b|cream|kefir|half and half/],
  ['Meat & seafood', /chicken|beef|pork|steak|turkey|salmon|tuna steak|shrimp|\bfish|sausage|bacon|lamb|\bribs?\b/],
  ['Deli', /\bdeli|salami|prosciutto|hummus|rotisserie|sliced/],
  ['Bakery', /bread|bagel|tortilla|\bbuns?\b|muffin|croissant|baguette|pita|\bcake/],
  ['Produce', /apple|banana|orange|lemon|lime|berr(y|ies)|grape|avocado|tomato|lettuce|spinach|kale|onion|garlic|potato|carrot|celery|pepper|cucumber|broccoli|mushroom|cilantro|basil|parsley|ginger|fruit|veg|salad|zucchini|squash|peach|pear|mango|melon|corn|tofu/],
  ['Drinks', /water|soda|juice|coke|pepsi|sprite|la ?croix|gatorade|kombucha|energy drink/],
  ['Snacks', /chips|cracker|cookie|candy|chocolate|\bnuts\b|almonds|popcorn|pretzel|granola|bars?$/],
  ['Pantry', /pasta|spaghetti|noodle|rice|beans|\bcan(ned)?\b|soup|sauce|ketchup|mustard|mayo|\boil\b|vinegar|cereal|oats|oatmeal|peanut butter|jam|jelly|honey|coffee|\btea\b|salsa|broth/],
  ['Household', /paper towel|toilet paper|\btp\b|trash bag|garbage bag|detergent|dish soap|sponge|bleach|cleaner|wipes|foil|plastic wrap|ziploc|batter(y|ies)|light ?bulb|napkin|laundry|dryer sheet|pet|cat |dog /],
  ['Personal care', /shampoo|conditioner|\bsoap|toothpaste|toothbrush|floss|deodorant|razor|lotion|sunscreen|tylenol|advil|ibuprofen|vitamin|tampon|\bpads\b|tissues|q-?tips/],
];
const guessAisle = name => AISLE_WORDS.find(([, re]) => re.test(String(name).toLowerCase()))?.[0] || 'Other';
// The same thing bought before keeps the aisle it ended up in (by the model or by hand).
const knownAisle = db.prepare(`SELECT aisle, aisle_by FROM groceries
  WHERE name = ? COLLATE NOCASE AND aisle_by IN ('ai', 'you') ORDER BY aisle_by = 'you' DESC, id DESC LIMIT 1`);
// Gives a new item its aisle; true when it's only a guess and the model should look.
function placeAisle(id) {
  const g = row('groceries', id), known = knownAisle.get(g.name);
  db.prepare('UPDATE groceries SET aisle = ?, aisle_by = ? WHERE id = ?').run(known?.aisle ?? guessAisle(g.name), known?.aisle_by ?? 'guess', id);
  return !known;
}
// Items added close together go to the model in one request.
const aislePending = new Set();
function queueAisles(ids) {
  if (!ids.length) return;
  const idle = !aislePending.size;
  ids.forEach(id => aislePending.add(id));
  if (idle) queueModel('aisles', pickAisles);
}
async function pickAisles() {
  const items = [...aislePending].map(id => row('groceries', id)).filter(g => g && !g.deleted_at && g.aisle_by === 'guess');
  aislePending.clear();
  if (!items.length) return;
  const t = Date.now();
  const reply = await ollama({
    content: 'Sort a grocery list by where each item is found in a typical American supermarket. Sections:\n'
      + AISLES.map(([n, hint]) => `${n}: ${hint}`).join('\n')
      + '\n\nFor each numbered item, give its section.\n' + items.map((g, n) => `${n}. ${g.name}`).join('\n'),
  }, { format: { type: 'object', properties: Object.fromEntries(items.map((_, n) => [n, { type: 'string', enum: AISLE_NAMES }])), required: items.map((_, n) => String(n)) } });
  const out = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
  const set = db.prepare("UPDATE groceries SET aisle = ?, aisle_by = 'ai' WHERE id = ? AND aisle_by = 'guess' AND deleted_at IS NULL");
  let changed = 0;
  items.forEach((g, n) => { if (AISLE_NAMES.includes(out[n])) changed += Number(set.run(out[n], g.id).changes); });
  console.log(`aisles for ${items.length} item${items.length === 1 ? '' : 's'} (${((Date.now() - t) / 1000).toFixed(1)}s): ${items.map((g, n) => `${g.name} → ${out[n]}`).join(', ')}`);
  if (changed) bump();
}

// ---------- meals: a shopping list for a dish, from the local model ----------
// Through the same queue as everything else, but the caller waits for the answer.
const askModel = fn => new Promise((resolve, reject) => queueModel('meal', () => fn().then(resolve, reject)));
async function suggestIngredients(name) {
  const t = Date.now();
  const reply = await ollama({
    content: `Two roommates are making "${name}" for dinner. List what they'd buy at the grocery store for it, as short shopping-list names `
      + '("Ground beef", "Tortillas", "Shredded cheese"). Add a quantity only where it matters ("2 avocados"). '
      + 'Leave out water, salt, black pepper and cooking oil. Usually 4 to 12 items.',
  }, { format: { type: 'object', properties: { ingredients: { type: 'array', items: { type: 'string' } } }, required: ['ingredients'] } });
  const out = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? '{}');
  console.log(`ingredients for ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  return ingredientList(out.ingredients);
}
// Trimmed, no blanks, no repeats, and a sane length.
function ingredientList(v) {
  const seen = new Set();
  return (Array.isArray(v) ? v : String(v ?? '').split('\n')).map(s => String(s).trim()).filter(s => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase())).slice(0, 40);
}

// Two passes: the model reads digits far more accurately when it only has to
// transcribe, and extracts fields more reliably from text than from pixels.
async function scanReceipt(b64) {
  const transcript = await ollama({
    content: 'Transcribe this receipt exactly, line by line, keeping each price on the same line as its label. Output only the transcription.',
    images: [b64],
  });
  const r = JSON.parse(await ollama({
    content: `Here is a transcribed store receipt:\n\n${transcript}\n\n` +
      'Extract: "merchant" (the store or business name), "date" (purchase date as YYYY-MM-DD, empty if absent), ' +
      '"items" (every purchased line item with its line total in dollars; for quantity lines use the amount, not the unit price; ' +
      'rewrite abbreviated names in plain English, e.g. "WHL MLK GAL" -> "Whole milk (gallon)"), ' +
      '"subtotal" (the SUBTOTAL line), "tax" (sum of all tax lines), and "total" (the final amount charged, from the TOTAL line, not the subtotal). ' +
      'Copy numbers exactly as they appear in the transcript.',
  }, { format: RECEIPT_SCHEMA }));

  // Receipts are printed in ALL CAPS; "Paper towels 6pk" reads better than "PAPER TOWELS 6PK".
  const unshout = s => /[a-z]/.test(s) ? s : s.toLowerCase().replace(/^\w/, c => c.toUpperCase());
  for (const i of r.items) i.name = unshout(String(i.name).trim());
  if (r.merchant === r.merchant.toUpperCase()) r.merchant = r.merchant.toLowerCase().replace(/(^|[\s-])\w/g, c => c.toUpperCase());

  // The extraction pass sometimes drops a date that's plainly in the transcript.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) {
    const m = transcript.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
    r.date = m ? `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
  }

  // Don't trust the model's arithmetic: derive what we can and flag mismatches.
  const itemSum = round2(r.items.reduce((a, i) => a + (Number(i.price) || 0), 0));
  if (!(r.subtotal > 0)) r.subtotal = itemSum;
  if (!(r.total > 0)) r.total = round2(r.subtotal + (r.tax || 0));
  if (r.total >= r.subtotal) r.tax = round2(r.total - r.subtotal);
  r.warnings = [];
  if (Math.abs(itemSum - r.subtotal) > 0.011)
    r.warnings.push(`Items add up to $${itemSum.toFixed(2)} but the subtotal reads $${r.subtotal.toFixed(2)}. Some line may be misread.`);
  if (r.total < r.subtotal)
    r.warnings.push(`Total ($${r.total.toFixed(2)}) is less than the subtotal ($${r.subtotal.toFixed(2)}). Check the total.`);
  r.transcript = transcript;
  return r;
}

// Third pass: group items into a few categories and guess what roommates would
// split. Anything on the shared grocery list is shared; anything on one person's
// list is theirs. Everything else defaults to whoever paid unless the model
// recognizes a household staple.
// Compact on purpose: item numbers instead of one object per item keeps the
// model's output short, which is most of the time on a long receipt.
const SORT_SCHEMA = {
  type: 'object',
  properties: {
    groups: { type: 'array', items: { type: 'object', properties: { category: { type: 'string' }, items: { type: 'array', items: { type: 'integer' } } }, required: ['category', 'items'] } },
    shared: { type: 'array', items: { type: 'integer' } },
    matches: { type: 'array', items: { type: 'object', properties: { item: { type: 'integer' }, entry: { type: 'integer' } }, required: ['item', 'entry'] } },
  },
  required: ['groups', 'shared', 'matches'],
};

async function sortItems(items, { scanner } = {}) {
  const list = db.prepare(`SELECT id, name, for_person FROM groceries
    WHERE deleted_at IS NULL AND (done = 0 OR done_at > datetime('now', '-2 days')) ORDER BY id`).all();
  const whose = g => g.for_person == null ? 'shared' : g.for_person === scanner ? 'the shopper' : 'the roommate';
  const out = new Map(); // item number -> { category, shared, list }
  try {
    const r = JSON.parse(await ollama({
      content: 'Two roommates share a kitchen. One of them bought these items:\n' +
        items.map((it, n) => `${n}. ${it.name}`).join('\n') +
        '\n\nTheir grocery list:\n' + (list.length ? list.map((g, n) => `${n}. ${g.name} (wanted by: ${whose(g)})`).join('\n') : '(empty)') +
        '\n\nReturn:\n' +
        '- "groups": every item number placed in exactly one category with a short plural name such as Produce, Dairy & eggs, Meat, Bakery, Pantry, Spices, ' +
        'Snacks, Drinks, Frozen, Alcohol, Cleaning, Paper goods, Toiletries, Household. Use as few categories as possible; all herbs, spices and seasonings go in "Spices".\n' +
        '- "shared": the item numbers roommates would normally split: cleaning supplies, paper towels, toilet paper, trash bags, dish and laundry soap, ' +
        'cooking oil, salt, pepper, spices, condiments, and kitchen basics like eggs, milk, butter, flour, sugar. ' +
        'Leave out snacks, drinks, alcohol, ready meals, personal care and food one person would eat on their own.\n' +
        '- "matches": {item, entry} pairs where a bought item is the same thing as a grocery list entry (any brand or size). Most items are not on the list.',
    }, { format: SORT_SCHEMA }));
    for (const g of r.groups) for (const n of g.items) out.set(n, { category: g.category });
    for (const n of r.shared) if (out.has(n)) out.get(n).shared = true;
    for (const m of r.matches) if (out.has(m.item)) out.get(m.item).list = m.entry;
  } catch (e) { console.warn('sorting items failed:', e.message); }
  // Keep a category coherent: if most of it is shared (or personal), all of it is.
  // Spices shouldn't come back 14 shared and 1 not. List matches still win below.
  const cats = Map.groupBy([...out.values()], o => o.category);
  for (const group of cats.values()) {
    const shared = group.filter(o => o.shared).length / group.length;
    if (shared >= 2 / 3 || shared <= 1 / 3) for (const o of group) o.shared = shared >= 2 / 3;
  }
  // The model over-matches ("Gatorade" -> "eggs"), so a match needs a shared word.
  const words = s => String(s).toLowerCase().match(/[a-z]{3,}/g)?.map(w => w.replace(/(es|s)$/, '')) || [];
  const sameThing = (item, g) => { const a = words(item); return words(g).some(w => a.some(x => x.startsWith(w) || w.startsWith(x))); };
  const titled = s => s ? s[0].toUpperCase() + s.slice(1) : 'Other';
  return items.map((it, n) => {
    const o = out.get(n) || {};
    const g = list[o.list] && sameThing(it.name, list[o.list].name) ? list[o.list] : null;
    const assign = g ? (g.for_person == null ? 'shared' : g.for_person === scanner ? 'payer' : 'other') : o.shared ? 'shared' : 'payer';
    return { ...it, category: titled(String(o.category || '').trim()), assign, ...(g ? { grocery_id: g.id } : {}) };
  });
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, limit = 15e6) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw new Error('too large'); chunks.push(c); }
  const raw = Buffer.concat(chunks).toString();
  return raw ? JSON.parse(raw) : {};
}

const cents = v => Math.round(Number(v) * 100);

// ---------- history: every change is logged, nothing is ever really deleted ----------
const fmt$ = c => '$' + (c / 100).toFixed(2);
const fmtDay = d => new Date(d + 'T12:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
// A meal from a form: a name, a real day, a cook who's one of you (or null for both), and its shopping list.
function mealFields(body) {
  const name = String(body.name ?? '').trim();
  if (!name) throw Object.assign(new Error("Say what's cooking"), { code: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date ?? '')) throw Object.assign(new Error('Pick a day'), { code: 400 });
  const cook = people().some(p => p.id === Number(body.cook)) ? Number(body.cook) : null;
  return { name, date: body.date, cook, ingredients: ingredientList(body.ingredients) };
}
const pname = id => people().find(p => p.id === Number(id))?.name ?? 'someone';
const otherOf = id => people().find(p => p.id !== Number(id))?.id;
const row = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
// Soft-deletable tables and the section of the app each belongs to.
const SECTION = { expenses: 'money', recurring: 'money', groceries: 'list', stickies: 'notes', games: 'games', plays: 'games', meals: 'meals', chores: 'chores' };
const NOUN = { expenses: 'charge', recurring: 'recurring charge', groceries: 'list item', stickies: 'note', games: 'game', plays: 'game result', meals: 'meal', chores: 'chore' };
const DESCRIBE = {
  expenses: e => { const sh = JSON.parse(e.shares), d = otherOf(e.paid_by);
    return `"${e.description}": ${pname(e.paid_by)} paid ${fmt$(e.amount_cents)}, ${pname(d)} owes ${fmt$(sh[d] ?? 0)}`; },
  recurring: r => `"${r.description}": ${fmt$(r.amount_cents)} ${r.frequency}, paid by ${pname(r.paid_by)}`,
  groceries: g => `"${g.name}"${g.for_person ? ` for ${pname(g.for_person)}` : ' (shared)'}`,
  stickies: n => `"${n.body.length > 80 ? n.body.slice(0, 80) + '…' : n.body}"`,
  games: g => `"${g.name}"`,
  plays: p => `${row('games', p.game_id)?.name ?? 'a game'}, ${p.winner ? `${pname(p.winner)} won` : 'a tie'} (${p.date})`,
  meals: m => `"${m.name}" for ${new Date(m.date + 'T12:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`,
  chores: c => `"${c.name}" (${c.owner ? 'private, ' : ''}${scheduleText(c).replace(/^./, ch => ch.toLowerCase())})`,
};
const insEvent = db.prepare(`INSERT INTO events (person, section, action, summary, ref_table, ref_id, data, at)
  VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`);
function log(actor, section, action, summary, { table = null, id = null, data = null, at = null } = {}) {
  insEvent.run(actor ?? null, section, action, summary, table, id, data == null ? null : JSON.stringify(data), at);
  if (!at && NOTIFY.has(`${section} ${action}`)) notify(actor, summary);
}

// Which logged changes ping the other person's phone, as "section action".
const NOTIFY = new Set(['notes add']);
// Push a change to the other person's phone through ntfy. Off until a phone opens notification
// setup, which writes DATA_DIR/ntfy.json with a random topic per person (see ntfyConfig).
// { "server": "https://ntfy.sh", "click": "https://...ts.net", "topics": { "1": "...", "2": "..." } }
const NTFY_FILE = path.join(DATA, 'ntfy.json');
const readNtfy = () => fs.existsSync(NTFY_FILE) ? JSON.parse(fs.readFileSync(NTFY_FILE, 'utf8')) : null;
function ntfyConfig(click) {
  const cfg = readNtfy() ?? { server: 'https://ntfy.sh', topics: {} };
  let changed = !fs.existsSync(NTFY_FILE);
  if (!cfg.click && click) { cfg.click = click; changed = true; }
  for (const p of people()) if (!cfg.topics[p.id]) {
    cfg.topics[p.id] = `roomies-${crypto.randomBytes(12).toString('hex')}`;
    changed = true;
  }
  if (changed) fs.writeFileSync(NTFY_FILE, JSON.stringify(cfg, null, 2) + '\n');
  return cfg;
}
function ntfySend(cfg, topic, message, title = 'Roomies') {
  return fetch(`${cfg.server || 'https://ntfy.sh'}/${topic}`, {
    method: 'POST',
    headers: { Title: title, ...(cfg.click && { Click: cfg.click }) },
    body: message,
  }).then(r => { if (!r.ok) throw new Error(`ntfy ${r.status}`); });
}
function notify(actor, summary) {
  if (!actor) return;
  try {
    const cfg = readNtfy(), topic = cfg?.topics?.[otherOf(actor)];
    if (topic) ntfySend(cfg, topic, `${pname(actor)} ${summary}`).catch(err => console.error('ntfy', err.message));
  } catch (err) { console.error('ntfy', err.message); }
}
// Notes with a "remind us on" day ping both phones at REMIND_HOUR that day, or as soon as the server
// is up after that. A note saved after that hour for the same day doesn't ping: you're looking at it.
const REMIND_HOUR = 9;
function sendReminders() {
  const now = new Date(), today = localDate(now);
  if (now.getHours() < REMIND_HOUR) return;
  const cfg = readNtfy();
  if (!cfg) return;
  const at = new Date(now); at.setHours(REMIND_HOUR, 0, 0, 0);
  const cutoff = at.toISOString().slice(0, 19).replace('T', ' '); // UTC, like updated_at
  const due = db.prepare(`SELECT * FROM stickies WHERE deleted_at IS NULL AND due_date = ? AND reminded_on IS NOT ?
    AND updated_at < ?`).all(today, today, cutoff);
  for (const n of due) {
    db.prepare('UPDATE stickies SET reminded_on = ? WHERE id = ?').run(today, n.id);
    for (const p of people()) {
      const topic = cfg.topics?.[p.id];
      if (topic) ntfySend(cfg, topic, n.body, 'Reminder').catch(err => console.error('ntfy', err.message));
    }
    console.log(`reminded about note ${n.id}`);
  }
}

// ---------- chores: schedules, reminders and the calendar feed ----------
const addDays = (d, n) => { const x = new Date(d + 'T12:00'); x.setDate(x.getDate() + n); return localDate(x); };
const weekday = d => new Date(d + 'T12:00').getDay();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ordinal = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
const choreDays = c => c.weekdays ? c.weekdays.split(',').map(Number) : [weekday(c.anchor)];
// Same wording as the app's chore sheet.
function scheduleText(c) {
  const n = c.every, s = n === 1 ? '' : 's';
  if (c.repeat === 'once') return 'Once';
  if (c.repeat === 'days') return n === 1 ? 'Every day' : n % 7 === 0 ? `Every ${n / 7 === 1 ? '' : n / 7 + ' '}week${n / 7 === 1 ? '' : 's'} after it's done` : `Every ${n} days`;
  if (c.repeat === 'weekly') return `Every ${n === 1 ? '' : n + ' '}week${s} on ${choreDays(c).sort().map(d => WEEKDAYS[d]).join(', ')}`;
  return `Every ${n === 1 ? '' : n + ' '}month${s} on the ${ordinal(Number(c.anchor.slice(8, 10)))}`;
}
// The first day after `after` that a weekly or monthly schedule lands on. Both count from the anchor:
// "every 2 weeks" means the anchor's week, two weeks on, and so on.
function nextOn(c, after) {
  if (c.repeat === 'weekly') {
    const days = choreDays(c), start = addDays(c.anchor, -weekday(c.anchor));
    for (let d = addDays(after, 1), i = 0; i < 7 * c.every + 7; i++, d = addDays(d, 1)) {
      const weeks = Math.round(dayDiff(start, addDays(d, -weekday(d))) / 7);
      if (weeks >= 0 && weeks % c.every === 0 && days.includes(weekday(d))) return d;
    }
  }
  if (c.repeat === 'monthly') {
    const [ay, am, ad] = c.anchor.split('-').map(Number);
    for (let k = 0; k < 1200; k += c.every) {
      const y = ay + Math.floor((am - 1 + k) / 12), m = (am - 1 + k) % 12;
      const d = localDate(new Date(y, m, Math.min(ad, new Date(y, m + 1, 0).getDate()), 12)); // the 31st is Feb 28th
      if (d > after) return d;
    }
  }
  return null;
}
// After doing it on `day`. "Every 5 days" counts from then; a fixed schedule moves to its next slot after
// whichever is later, the day it was due or today, so doing Sunday's chore on Saturday doesn't make it due Sunday too.
// Skipping counts from the later of the two either way.
function nextDue(c, day, { skip = false } = {}) {
  if (c.repeat === 'once') return null;
  const later = c.due_date && c.due_date > day ? c.due_date : day;
  return c.repeat === 'days' ? addDays(skip ? later : day, c.every) : nextOn(c, later);
}
// Upcoming days it's due, for the calendar. Overdue shows up today.
function choreDates(c, until, max = 60) {
  const today = localDate(), out = [];
  if (!c.due_date) return out;
  let d = c.due_date < today ? today : c.due_date;
  while (d && d <= until && out.length < max) {
    out.push(d);
    d = c.repeat === 'once' ? null : c.repeat === 'days' ? addDays(d, c.every) : nextOn(c, d);
  }
  return out;
}
const fail = msg => { throw Object.assign(new Error(msg), { code: 400 }); };
// A live chore the person asking may see. Someone else's personal chore doesn't exist, as far as they know.
function choreFor(id, actor) {
  const c = row('chores', id);
  if (!c || c.deleted_at || (c.owner && c.owner !== actor)) fail('That chore is gone');
  return c;
}
// A chore from the form. Personal ones belong to whoever saved them.
function choreFields(body, actor) {
  const name = String(body.name ?? '').trim().slice(0, 80);
  if (!name) fail('Name the chore');
  const ids = people().map(p => p.id);
  const owner = body.private ? actor : null;
  if (body.private && !actor) fail('Pick who you are first');
  const repeat = ['days', 'weekly', 'monthly', 'once'].includes(body.repeat) ? body.repeat : 'days';
  const every = Math.min({ days: 365, weekly: 12, monthly: 24, once: 1 }[repeat], Math.max(1, Math.round(Number(body.every) || 1)));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.due ?? '')) fail(repeat === 'once' ? 'Pick a day' : 'Pick when it\'s next due');
  const weekdays = repeat === 'weekly' ? [...new Set((body.weekdays || []).map(Number).filter(d => d >= 0 && d < 7))].sort().join(',') : '';
  const c = {
    name, owner, notes: String(body.notes ?? '').trim().slice(0, 1000),
    assignee: owner ? null : ids.includes(Number(body.assignee)) ? Number(body.assignee) : null,
    rotate: owner ? 0 : body.rotate ? 1 : 0,
    repeat, every, weekdays, anchor: body.due, due_date: body.due,
    remind_due: body.remind_due ? 1 : 0, remind_overdue: body.remind_overdue ? 1 : 0,
  };
  if (c.rotate && !c.assignee) c.assignee = actor ?? ids[0];
  // "Every week on Sunday" starting on a Wednesday starts that Sunday.
  if (repeat === 'weekly' && !choreDays(c).includes(weekday(c.anchor))) c.due_date = nextOn(c, addDays(c.anchor, -1));
  // Due today and it's past the reminder hour: you're looking at it, no need to ping.
  c.reminded_on = c.due_date <= localDate() && new Date().getHours() >= REMIND_HOUR ? localDate() : null;
  return c;
}
const setting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const setSetting = (k, v) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v == null ? null : String(v));
// Each calendar feed is a long random link: one for the house, one per person for their private chores.
const calKey = who => who === 'house' ? 'cal_token_house' : `cal_token_${who}`;
function calToken(who, { fresh = false } = {}) {
  let t = setting(calKey(who));
  if (!t || fresh) setSetting(calKey(who), t = crypto.randomBytes(18).toString('base64url'));
  return t;
}
// Where calendar apps fetch feeds from. Google fetches from its own servers, so it needs an address outside
// the tailnet: CAL_URL, e.g. a `tailscale funnel` that exposes only /cal. Otherwise the app's own address.
const CAL_URL = process.env.CAL_URL || null;

// ICS text: escaped values, CRLF lines folded at 75 bytes.
const icsText = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function icsFold(line) {
  const parts = []; let cur = '', len = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (len + b > (parts.length ? 74 : 75)) { parts.push(cur); cur = ''; len = 0; }
    cur += ch; len += b;
  }
  return [...parts, cur].join('\r\n ');
}
const icsDay = d => d.replaceAll('-', '');
function icsCalendar(name, events) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Roomies//Chores//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(name)}`, 'X-WR-TIMEZONE:' + Intl.DateTimeFormat().resolvedOptions().timeZone,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) lines.push('BEGIN:VEVENT', `UID:${e.uid}@roomies`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${icsDay(e.date)}`, `DTEND;VALUE=DATE:${icsDay(addDays(e.date, 1))}`,
    `SUMMARY:${icsText(e.title)}`, ...(e.desc ? [`DESCRIPTION:${icsText(e.desc)}`] : []),
    ...(e.url ? [`URL:${e.url}`] : []), `CATEGORIES:${icsText(e.cat || 'Chores')}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  lines.push('END:VCALENDAR');
  return lines.map(icsFold).join('\r\n') + '\r\n';
}
// Three months ahead of chores (and, on the house calendar if you want them, planned dinners).
function calendarFeed(token) {
  const who = token === setting(calKey('house')) ? 'house' : people().find(p => token === setting(calKey(p.id)))?.id;
  if (!who) return null;
  const name = who === 'house' ? 'Roomies chores' : `${pname(who)}'s chores (private)`;
  if (setting('cal_on') !== '1') return icsCalendar(name, []); // off: subscribed calendars empty out
  const today = localDate(), until = addDays(today, 92), click = readNtfy()?.click;
  const chores = db.prepare(`SELECT * FROM chores WHERE deleted_at IS NULL AND due_date IS NOT NULL AND ${who === 'house' ? 'owner IS NULL' : 'owner = ?'}`)
    .all(...(who === 'house' ? [] : [who]));
  const events = [];
  for (const c of chores) choreDates(c, until).forEach((d, i) => {
    // Whose turn it is is only known for the next one; after that a rotating chore alternates.
    const turn = c.assignee && (!c.rotate || i === 0) ? c.assignee : null;
    const late = i === 0 && c.due_date < today;
    events.push({ uid: `chore-${c.id}-${d}`, date: d,
      title: `${late ? 'Overdue: ' : ''}${c.name}${turn ? ` (${pname(turn)})` : ''}`,
      desc: [scheduleText(c) + (c.rotate ? ', taking turns' : ''), late && `Was due ${fmtDay(c.due_date)}.`, c.notes, click && `Mark it done in Roomies: ${click}`].filter(Boolean).join('\n\n'),
      url: click });
  });
  if (who === 'house' && setting('cal_meals') === '1')
    for (const m of db.prepare('SELECT * FROM meals WHERE deleted_at IS NULL AND date BETWEEN ? AND ?').all(addDays(today, -14), until))
      events.push({ uid: `meal-${m.id}`, date: m.date, cat: 'Dinner', url: click,
        title: `Dinner: ${m.name}${m.cook ? ` (${pname(m.cook)} cooking)` : ''}`, desc: JSON.parse(m.ingredients).join(', ') });
  return icsCalendar(name, events);
}

// Publish through ntfy's JSON API, which takes buttons. Each "Done" button POSTs straight to this
// server from the phone (it's on the tailnet), as that person.
function ntfyPublish(cfg, topic, msg) {
  return fetch(cfg.server || 'https://ntfy.sh', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic, ...(cfg.click && { click: cfg.click }), ...msg }),
  }).then(r => { if (!r.ok) throw new Error(`ntfy ${r.status}`); });
}
// Every morning at REMIND_HOUR: what's due today (for chores that remind on the day) and what's
// overdue (for chores that nag), one notification per person. A personal chore only goes to its owner;
// a shared one to whoever's job it is, or both of you if it's anyone's.
function choreReminders() {
  const now = new Date(), today = localDate(now);
  if (now.getHours() < REMIND_HOUR) return;
  const cfg = readNtfy();
  if (!cfg) return;
  const due = db.prepare(`SELECT * FROM chores WHERE deleted_at IS NULL AND due_date IS NOT NULL AND reminded_on IS NOT ?
    AND ((remind_due AND due_date = ?) OR (remind_overdue AND due_date < ?)) ORDER BY due_date, id`).all(today, today, today);
  if (!due.length) return;
  const mark = db.prepare('UPDATE chores SET reminded_on = ? WHERE id = ?');
  const byPerson = new Map();
  for (const c of due) {
    mark.run(today, c.id);
    for (const p of c.owner ? [c.owner] : c.assignee ? [c.assignee] : people().map(p => p.id))
      byPerson.set(p, [...byPerson.get(p) ?? [], c]);
  }
  for (const [pid, cs] of byPerson) {
    const topic = cfg.topics?.[pid];
    if (!topic) continue;
    const when = c => { const n = dayDiff(c.due_date, today); return n === 0 ? 'due today' : n === 1 ? 'a day overdue' : `${n} days overdue`; };
    ntfyPublish(cfg, topic, {
      title: cs.length === 1 ? cs[0].name : `${cs.length} chores`,
      message: cs.map(c => cs.length === 1 ? `${when(c)[0].toUpperCase()}${when(c).slice(1)}.${c.notes ? ' ' + c.notes : ''}` : `${c.name}: ${when(c)}`).join('\n'),
      tags: ['broom'],
      ...(cfg.click && { actions: cs.slice(0, 3).map(c => ({
        action: 'http', label: cs.length === 1 ? 'Done' : `Done: ${c.name.slice(0, 24)}`, method: 'POST', clear: cs.length === 1,
        url: `${cfg.click}/api/chores/${c.id}/done`,
        headers: { 'content-type': 'application/json', 'x-person': String(pid) },
        body: JSON.stringify({ due: c.due_date }),
      })) }),
    }).catch(err => console.error('ntfy', err.message));
    console.log(`reminded ${pname(pid)} about ${cs.length} chore${cs.length === 1 ? '' : 's'}`);
  }
}

const logRow = (actor, action, verb, table, id) => {
  const r = row(table, id);
  log(actor, SECTION[table], action, `${verb} the ${NOUN[table]} ${DESCRIBE[table](r)}`, { table, id, data: r });
};
function softDelete(actor, table, id) {
  if (!row(table, id) || row(table, id).deleted_at) return;
  db.prepare(`UPDATE ${table} SET deleted_at = datetime('now') WHERE id = ?`).run(id);
  logRow(actor, 'delete', 'deleted', table, id);
}

// First run with history: write what's already in the database as the start of the log.
if (!db.prepare('SELECT COUNT(*) n FROM events').get().n) {
  const seed = [];
  for (const e of db.prepare('SELECT * FROM expenses').all()) seed.push([e.created_at, e.paid_by, 'expenses', e]);
  for (const r of db.prepare('SELECT * FROM recurring').all()) seed.push([r.created_at, r.paid_by, 'recurring', r]);
  for (const g of db.prepare('SELECT * FROM groceries').all()) seed.push([g.created_at, g.added_by, 'groceries', g]);
  for (const n of db.prepare('SELECT * FROM stickies').all()) seed.push([n.created_at, n.author, 'stickies', n]);
  for (const g of db.prepare('SELECT * FROM games').all()) seed.push([g.created_at, null, 'games', g]);
  for (const p of db.prepare('SELECT * FROM plays').all()) seed.push([p.created_at, null, 'plays', p]);
  seed.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [at, actor, table, r] of seed)
    log(actor, SECTION[table], 'add', `added the ${NOUN[table]} ${DESCRIBE[table](r)}`, { table, id: r.id, data: r, at });
}

// Everything, deleted rows included. The weekly snapshot writes this next to the .db copy.
function dump() {
  const out = { exported_at: new Date().toISOString() };
  for (const t of ['people', 'expenses', 'recurring', 'groceries', 'stickies', 'house', 'notes', 'games', 'plays', 'meals', 'restock_skips', 'chores', 'chore_log', 'settings', 'events'])
    out[t] = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
  return out;
}

// ---------- weekly backup snapshot (Syncthing carries the folder to the Beelink) ----------
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(os.homedir(), 'RoomiesBackup');
const KEEP_SNAPSHOTS = 26; // half a year of weeks
const snapshots = () => fs.existsSync(BACKUP_DIR)
  ? fs.readdirSync(BACKUP_DIR).filter(f => /^roomies-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort() : [];
function backup({ force = false } = {}) {
  try {
    const last = snapshots().at(-1)?.slice(8, 18);
    if (!force && last && Date.now() - new Date(last + 'T00:00') < 7 * 864e5) return;
    fs.mkdirSync(path.join(BACKUP_DIR, 'receipts'), { recursive: true });
    const base = path.join(BACKUP_DIR, `roomies-${localDate()}`);
    fs.rmSync(base + '.db', { force: true }); // VACUUM INTO won't overwrite
    db.exec(`VACUUM INTO '${(base + '.db').replace(/'/g, "''")}'`);
    fs.writeFileSync(base + '.json', JSON.stringify(dump(), null, 1));
    for (const f of fs.readdirSync(RECEIPTS)) {
      const to = path.join(BACKUP_DIR, 'receipts', f);
      if (!fs.existsSync(to)) fs.copyFileSync(path.join(RECEIPTS, f), to);
    }
    for (const old of snapshots().slice(0, -KEEP_SNAPSHOTS))
      for (const ext of ['.db', '.json']) fs.rmSync(path.join(BACKUP_DIR, old.replace('.db', ext)), { force: true });
    console.log(`backup written to ${base}.db`);
  } catch (e) { console.error('backup failed:', e.message); }
}
backup();
setInterval(backup, 6 * 60 * 60 * 1000);
sendReminders();
setInterval(sendReminders, 5 * 60 * 1000);
choreReminders();
setInterval(choreReminders, 5 * 60 * 1000);

// Games without the model's icon yet (added before icons, or while Ollama was down) get a stand-in now
// and the model's pick shortly after.
for (const g of db.prepare("SELECT * FROM games WHERE deleted_at IS NULL AND (icon IS NULL OR icon_by = 'guess')").all()) {
  if (!g.icon) db.prepare("UPDATE games SET icon = ?, icon_by = 'guess' WHERE id = ?").run(guessIcon(g.name), g.id);
  queueIcon(g.id);
}
// Same for list items still on a keyword guess (or added before aisles existed).
queueAisles(db.prepare("SELECT id FROM groceries WHERE deleted_at IS NULL AND done = 0 AND (aisle IS NULL OR aisle_by = 'guess')").all()
  .map(g => g.id).filter(id => row('groceries', id).aisle_by === 'guess' || placeAisle(id)));

const routes = {
  'GET /api/state': ({ actor }) => state(actor),
  'GET /api/version': () => ({ version }),

  'GET /api/history': ({ query, actor }) => {
    const section = query.get('section');
    const before = Number(query.get('before')) || 2 ** 53;
    // Nobody sees the history of the other person's personal chores.
    const where = `id < ?${section ? ' AND section = ?' : ''} AND NOT (ref_table = 'chores'
      AND ref_id IN (SELECT id FROM chores WHERE owner IS NOT NULL AND owner IS NOT ?))`;
    const args = section ? [before, section, actor] : [before, actor];
    const events = db.prepare(`SELECT id, at, person, section, action, summary, ref_table, ref_id FROM events
      WHERE ${where} ORDER BY id DESC LIMIT 100`).all(...args);
    // A delete can be undone while the row is still deleted, from its latest delete only.
    const latest = db.prepare('SELECT MAX(id) id FROM events WHERE ref_table = ? AND ref_id = ?');
    for (const e of events)
      e.restorable = e.action === 'delete' && e.ref_table in SECTION && !!row(e.ref_table, e.ref_id)?.deleted_at
        && latest.get(e.ref_table, e.ref_id).id === e.id;
    const last = snapshots().at(-1);
    return { events, more: events.length === 100, backup: { dir: BACKUP_DIR, last: last?.slice(8, 18) ?? null } };
  },
  'GET /api/backup': () => dump(),
  // Notification setup for the phone asking: its own topic, created on first ask.
  'GET /api/notify': ({ actor, query }) => {
    if (!actor) throw Object.assign(new Error('Pick who you are first'), { code: 400 });
    const cfg = ntfyConfig(query.get('click'));
    return { server: cfg.server || 'https://ntfy.sh', topic: cfg.topics[actor] };
  },
  'POST /api/notify/test': async ({ actor }) => {
    const cfg = readNtfy(), topic = cfg?.topics?.[actor];
    if (!topic) throw Object.assign(new Error('Set up notifications first'), { code: 400 });
    await ntfySend(cfg, topic, 'Notifications are working. You\'ll hear about new notes here.');
    return { ok: true };
  },
  'POST /api/restore': ({ body, actor }) => {
    const { table } = body, id = Number(body.id);
    if (!(table in SECTION) || !row(table, id)?.deleted_at) throw Object.assign(new Error("That's already back"), { code: 400 });
    if (table === 'chores' && row(table, id).owner && row(table, id).owner !== actor) fail("That's not yours to bring back");
    const when = row(table, id).deleted_at;
    db.prepare(`UPDATE ${table} SET deleted_at = NULL WHERE id = ?`).run(id);
    // A game's results went with it, so they come back with it.
    if (table === 'games') db.prepare('UPDATE plays SET deleted_at = NULL WHERE game_id = ? AND deleted_at = ?').run(id, when);
    logRow(actor, 'restore', 'restored', table, id);
    bump();
  },

  'PUT /api/people': ({ body, actor }) => {
    const upd = db.prepare('UPDATE people SET name = ? WHERE id = ?');
    const setZelle = db.prepare('UPDATE people SET zelle = ? WHERE id = ?');
    for (const p of body.people) {
      // Where they take Zelle: an email or phone number, as their bank has it.
      if ('zelle' in p) {
        const before = people().find(x => x.id === Number(p.id))?.zelle ?? null, z = String(p.zelle ?? '').trim() || null;
        if (z !== before) {
          setZelle.run(z, p.id);
          log(actor, 'money', 'edit', z ? `set ${pname(p.id)}'s Zelle to ${z}` : `removed ${pname(p.id)}'s Zelle`, { data: { id: p.id, from: before, to: z } });
        }
      }
      const was = pname(p.id), now = p.name?.trim();
      if (!now || now === was) continue;
      upd.run(now, p.id);
      log(actor, 'home', 'edit', `renamed ${was} to ${now}`, { data: { id: p.id, from: was, to: now } });
    }
    bump();
  },

  'POST /api/expenses': ({ body, actor }) => {
    const amount = cents(body.amount);
    if (!body.description?.trim() || !(amount > 0)) throw Object.assign(new Error('Description and amount are required'), { code: 400 });
    const shares = sharesFor(body, amount);
    const date = body.date || localDate();
    if (body.repeat === 'weekly' || body.repeat === 'monthly') {
      // The rule creates this expense (and future ones) itself when each date comes due.
      const { lastInsertRowid } = db.prepare(`INSERT INTO recurring (description, amount_cents, paid_by, shares, frequency, day, next_date)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(body.description.trim(), amount, Number(body.paid_by), JSON.stringify(shares),
        body.repeat, Number(date.slice(8, 10)), date);
      logRow(actor, 'add', 'set up', 'recurring', Number(lastInsertRowid));
      materializeRecurring();
      bump();
      return;
    }
    const { lastInsertRowid } = db.prepare(`INSERT INTO expenses (description, amount_cents, paid_by, shares, kind, date, receipt, items)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      body.description.trim(), amount, Number(body.paid_by), JSON.stringify(shares),
      body.kind === 'settle' ? 'settle' : 'expense', date,
      body.receipt || null, body.items ? JSON.stringify(body.items) : null);
    logRow(actor, 'add', 'added', 'expenses', Number(lastInsertRowid));
    // Whatever the receipt shows was bought comes off the grocery list.
    const got = db.prepare("UPDATE groceries SET done = 1, done_at = datetime('now') WHERE id = ? AND done = 0");
    for (const i of body.items || []) if (i.grocery_id) got.run(i.grocery_id);
    bump();
  },

  // Stopping a recurring bill keeps the expenses it already created.
  'DELETE /api/recurring/:id': ({ id, actor }) => { softDelete(actor, 'recurring', id); bump(); },

  'PATCH /api/expenses/:id': ({ id, body, actor }) => {
    db.prepare("UPDATE expenses SET paid_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?").run(body.paid ? 1 : 0, id);
    log(actor, 'money', body.paid ? 'paid' : 'unpaid', `marked "${row('expenses', id).description}" ${body.paid ? 'paid' : 'unpaid'}`, { table: 'expenses', id });
    bump();
  },
  // Reconcile: everything outstanding is now paid.
  // via: 'zelle' when the person who owes just sent it; the other phone hears about it.
  'POST /api/expenses/settle-all': ({ body, actor }) => {
    const open = db.prepare('SELECT id, description FROM expenses WHERE paid_at IS NULL AND deleted_at IS NULL').all();
    const owed = -(balances()[actor] ?? 0);
    db.prepare("UPDATE expenses SET paid_at = datetime('now') WHERE paid_at IS NULL AND deleted_at IS NULL").run();
    const n = `${open.length} charge${open.length === 1 ? '' : 's'}`;
    if (body.via === 'zelle' && owed > 0) {
      const summary = `paid ${pname(otherOf(actor))} ${fmt$(owed)} by Zelle, clearing ${n}`;
      log(actor, 'money', 'paid', summary, { data: open });
      notify(actor, summary);
    } else if (open.length) log(actor, 'money', 'paid', `marked all ${open.length} unpaid charge${open.length === 1 ? '' : 's'} paid`, { data: open });
    bump();
  },
  'DELETE /api/expenses/:id': ({ id, actor }) => { softDelete(actor, 'expenses', id); bump(); },

  'POST /api/groceries': ({ body, actor }) => {
    const names = String(body.name || '').split(/\n|,/).map(s => s.trim()).filter(Boolean);
    const ins = db.prepare('INSERT INTO groceries (name, added_by, for_person) VALUES (?, ?, ?)');
    const ids = names.map(n => Number(ins.run(n, body.added_by ?? null, body.for_person ?? null).lastInsertRowid));
    for (const id of ids) logRow(actor, 'add', 'added', 'groceries', id);
    queueAisles(ids.filter(placeAisle));
    bump();
  },
  'PATCH /api/groceries/:id': ({ id, body, actor }) => {
    const g = row('groceries', id);
    if ('for_person' in body) {
      db.prepare('UPDATE groceries SET for_person = ? WHERE id = ?').run(body.for_person ?? null, id);
      log(actor, 'list', 'edit', `moved "${g.name}" to ${body.for_person ? `${pname(body.for_person)}'s list` : 'the shared list'}`, { table: 'groceries', id });
      bump();
      return;
    }
    if ('aisle' in body) {
      if (!AISLE_NAMES.includes(body.aisle)) throw Object.assign(new Error('Pick an aisle'), { code: 400 });
      db.prepare("UPDATE groceries SET aisle = ?, aisle_by = 'you' WHERE id = ?").run(body.aisle, id);
      log(actor, 'list', 'edit', `moved "${g.name}" to ${body.aisle}`, { table: 'groceries', id, data: { before: g } });
      bump();
      return;
    }
    db.prepare(`UPDATE groceries SET done = ?, done_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?`)
      .run(body.done ? 1 : 0, body.done ? 1 : 0, id);
    log(actor, 'list', body.done ? 'done' : 'undone', `${body.done ? 'checked off' : 'unchecked'} "${g.name}"`, { table: 'groceries', id });
    bump();
  },
  // Not now: a restock suggestion stays hidden for half its usual gap.
  'POST /api/restock/skip': ({ body, actor }) => {
    const name = String(body.name ?? '').trim();
    if (!name) throw Object.assign(new Error('Which item?'), { code: 400 });
    const d = new Date(); d.setDate(d.getDate() + Math.max(2, Math.round((restockEvery(name) || 7) / 2)));
    db.prepare('INSERT OR REPLACE INTO restock_skips (name, until) VALUES (?, ?)').run(name, localDate(d));
    log(actor, 'list', 'edit', `skipped the suggestion to restock "${name}" until ${fmtDay(localDate(d))}`);
    bump();
  },

  'POST /api/meals': ({ body, actor }) => {
    const m = mealFields(body);
    const { lastInsertRowid } = db.prepare('INSERT INTO meals (date, name, ingredients, cook) VALUES (?, ?, ?, ?)')
      .run(m.date, m.name, JSON.stringify(m.ingredients), m.cook);
    logRow(actor, 'add', 'planned', 'meals', Number(lastInsertRowid));
    bump();
    return { ...state(actor), added: Number(lastInsertRowid) };
  },
  'PATCH /api/meals/:id': ({ id, body, actor }) => {
    const before = row('meals', id);
    if (!before || before.deleted_at) throw Object.assign(new Error('No such meal'), { code: 400 });
    const m = mealFields(body);
    const ing = JSON.stringify(m.ingredients);
    // New ingredients haven't been to the store yet.
    db.prepare('UPDATE meals SET date = ?, name = ?, ingredients = ?, cook = ?, listed_at = CASE WHEN ? THEN listed_at END WHERE id = ?')
      .run(m.date, m.name, ing, m.cook, ing === before.ingredients ? 1 : 0, id);
    log(actor, 'meals', 'edit', `edited the meal ${DESCRIBE.meals(row('meals', id))}`, { table: 'meals', id, data: { before } });
    bump();
  },
  'DELETE /api/meals/:id': ({ id, actor }) => { softDelete(actor, 'meals', id); bump(); },
  // Put what these meals need on the grocery list, minus anything already on it.
  'POST /api/meals/shop': ({ body, actor }) => {
    const meals = (body.ids || []).map(id => row('meals', Number(id))).filter(m => m && !m.deleted_at);
    const onList = new Set(db.prepare('SELECT name FROM groceries WHERE done = 0 AND deleted_at IS NULL').all().map(g => g.name.trim().toLowerCase()));
    const ins = db.prepare('INSERT INTO groceries (name, added_by, for_person) VALUES (?, ?, NULL)');
    const ids = [];
    for (const m of meals) {
      const names = JSON.parse(m.ingredients).filter(n => !onList.has(n.toLowerCase()));
      names.forEach(n => { onList.add(n.toLowerCase()); ids.push(Number(ins.run(n, actor).lastInsertRowid)); });
      db.prepare("UPDATE meals SET listed_at = datetime('now') WHERE id = ?").run(m.id);
      if (names.length) log(actor, 'list', 'add', `added ${names.length} thing${names.length === 1 ? '' : 's'} for ${DESCRIBE.meals(m)}: ${names.join(', ')}`,
        { table: 'meals', id: m.id, data: ids.slice(-names.length) });
    }
    queueAisles(ids.filter(placeAisle));
    bump();
    return { ...state(actor), added: ids.length };
  },
  'POST /api/meals/ingredients': async ({ body }) => {
    const name = String(body.name ?? '').trim();
    if (!name) throw Object.assign(new Error('Name the meal first'), { code: 400 });
    return { ingredients: await askModel(() => suggestIngredients(name)) };
  },

  // ---------- chores ----------
  'POST /api/chores': ({ body, actor }) => {
    const c = choreFields(body, actor);
    const { lastInsertRowid } = db.prepare(`INSERT INTO chores (name, notes, owner, assignee, rotate, repeat, every, weekdays, anchor, due_date,
      remind_due, remind_overdue, reminded_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(c.name, c.notes, c.owner, c.assignee, c.rotate, c.repeat, c.every, c.weekdays, c.anchor, c.due_date,
        c.remind_due, c.remind_overdue, c.reminded_on, actor);
    logRow(actor, 'add', 'added', 'chores', Number(lastInsertRowid));
    bump();
    return { ...state(actor), added: Number(lastInsertRowid) };
  },
  'PATCH /api/chores/:id': ({ id, body, actor }) => {
    const before = choreFor(id, actor);
    const c = choreFields(body, actor);
    db.prepare(`UPDATE chores SET name = ?, notes = ?, owner = ?, assignee = ?, rotate = ?, repeat = ?, every = ?, weekdays = ?, anchor = ?,
      due_date = ?, remind_due = ?, remind_overdue = ?, reminded_on = ? WHERE id = ?`)
      .run(c.name, c.notes, c.owner, c.assignee, c.rotate, c.repeat, c.every, c.weekdays, c.anchor, c.due_date,
        c.remind_due, c.remind_overdue, c.due_date === before.due_date ? before.reminded_on : c.reminded_on, id);
    log(actor, 'chores', 'edit', `edited the chore ${DESCRIBE.chores(row('chores', id))}`, { table: 'chores', id, data: { before } });
    bump();
  },
  'DELETE /api/chores/:id': ({ id, actor }) => { choreFor(id, actor); softDelete(actor, 'chores', id); bump(); },
  // Done (or skipped) on a day, today unless you say otherwise. due: the due date the person was looking at,
  // so a notification's Done button tapped after the other person already did it doesn't count it twice.
  'POST /api/chores/:id/done': ({ id, body, actor }) => {
    const c = choreFor(id, actor);
    if (body.due && body.due !== c.due_date) return { ...state(actor), already: true };
    if (!c.due_date) fail("That one's already done");
    const skip = !!body.skip;
    if (skip && c.repeat === 'once') fail("A one-off can't be skipped. Change its day instead");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(body.date ?? '') && body.date <= localDate() ? body.date : localDate();
    const next = nextDue(c, day, { skip });
    // Taking turns: whoever didn't do it this time is up next.
    const turn = c.rotate && !skip ? otherOf(actor ?? c.assignee) ?? c.assignee : c.assignee;
    const { lastInsertRowid } = db.prepare('INSERT INTO chore_log (chore_id, person, skipped, date, prev_due, prev_assignee) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, actor, skip ? 1 : 0, day, c.due_date, c.assignee);
    db.prepare('UPDATE chores SET due_date = ?, assignee = ? WHERE id = ?').run(next, turn, c.id);
    const then = next ? `, next ${fmtDay(next)}${c.rotate && turn ? ` (${pname(turn)}'s turn)` : ''}` : '';
    log(actor, 'chores', skip ? 'skip' : 'done', `${skip ? 'skipped' : 'did'} "${c.name}"${day === localDate() ? '' : ` on ${fmtDay(day)}`}${then}`,
      { table: 'chores', id: c.id, data: row('chore_log', Number(lastInsertRowid)) });
    bump();
    return { ...state(actor), logged: Number(lastInsertRowid), next };
  },
  // Undo the latest done or skip: the chore goes back to when it was due and whose turn it was.
  'DELETE /api/chore-log/:id': ({ id, actor }) => {
    const l = row('chore_log', id);
    if (!l || l.deleted_at) fail("That's already undone");
    const c = choreFor(l.chore_id, actor);
    const latest = db.prepare('SELECT MAX(id) id FROM chore_log WHERE chore_id = ? AND deleted_at IS NULL').get(c.id).id;
    if (latest !== l.id) fail('Only the latest one can be undone');
    db.prepare("UPDATE chore_log SET deleted_at = datetime('now') WHERE id = ?").run(id);
    db.prepare('UPDATE chores SET due_date = ?, assignee = ? WHERE id = ?').run(l.prev_due, l.prev_assignee, c.id);
    log(actor, 'chores', 'undone', `undid ${l.skipped ? 'skipping' : 'doing'} "${c.name}" on ${fmtDay(l.date)}`, { table: 'chores', id: c.id, data: l });
    bump();
  },
  // Calendar settings and this person's feed links (made on first ask).
  'GET /api/calendar': ({ actor }) => {
    if (!actor) fail('Pick who you are first');
    return { on: setting('cal_on') === '1', meals: setting('cal_meals') === '1', base: CAL_URL,
      house: `/cal/${calToken('house')}.ics`, mine: `/cal/${calToken(actor)}.ics` };
  },
  'PUT /api/calendar': ({ body, actor }) => {
    for (const [k, key, what] of [['on', 'cal_on', 'calendar sync'], ['meals', 'cal_meals', 'dinners on the house calendar']]) {
      if (!(k in body) || (setting(key) === '1') === !!body[k]) continue;
      setSetting(key, body[k] ? '1' : '0');
      log(actor, 'chores', 'edit', `turned ${body[k] ? 'on' : 'off'} ${what}`);
    }
    bump();
    return routes['GET /api/calendar']({ actor });
  },
  // New links: anything subscribed to the old ones stops updating.
  'POST /api/calendar/reset': ({ actor }) => {
    if (!actor) fail('Pick who you are first');
    calToken('house', { fresh: true }); calToken(actor, { fresh: true });
    log(actor, 'chores', 'edit', 'made new calendar links');
    bump();
    return routes['GET /api/calendar']({ actor });
  },

  'POST /api/stickies': ({ body, actor }) => {
    const text = String(body.body ?? '').trim();
    if (!text) throw Object.assign(new Error('Write something on the note first'), { code: 400 });
    const { lastInsertRowid } = db.prepare('INSERT INTO stickies (body, color, author, due_date) VALUES (?, ?, ?, ?)').run(
      text, STICKY_COLORS.includes(body.color) ? body.color : 'yellow', body.author ?? null, body.due_date || null);
    logRow(actor, 'add', 'added', 'stickies', Number(lastInsertRowid));
    bump();
  },
  'PATCH /api/stickies/:id': ({ id, body, actor }) => {
    const text = String(body.body ?? '').trim();
    if (!text) throw Object.assign(new Error('Write something on the note first'), { code: 400 });
    const before = row('stickies', id);
    db.prepare("UPDATE stickies SET body = ?, color = ?, due_date = ?, updated_at = datetime('now') WHERE id = ?").run(
      text, STICKY_COLORS.includes(body.color) ? body.color : 'yellow', body.due_date || null, id);
    log(actor, 'notes', 'edit', `edited the note ${DESCRIBE.stickies(row('stickies', id))}`, { table: 'stickies', id, data: { before } });
    bump();
  },
  'DELETE /api/stickies/:id': ({ id, actor }) => { softDelete(actor, 'stickies', id); bump(); },
  'PUT /api/house': ({ body, actor }) => {
    const sec = ['WPA', 'WEP', 'nopass'].includes(body.wifi_security) ? body.wifi_security : 'WPA';
    const before = db.prepare('SELECT * FROM house WHERE id = 1').get();
    db.prepare('UPDATE house SET address = ?, wifi_ssid = ?, wifi_password = ?, wifi_security = ? WHERE id = 1')
      .run(String(body.address ?? '').trim(), String(body.wifi_ssid ?? '').trim(), String(body.wifi_password ?? ''), sec);
    log(actor, 'home', 'edit', 'updated the address and Wi-Fi', { data: { before, after: db.prepare('SELECT * FROM house WHERE id = 1').get() } });
    bump();
  },
  'PUT /api/notes': ({ body }) => {
    db.prepare("UPDATE notes SET body = ?, updated_by = ?, updated_at = datetime('now') WHERE id = 1")
      .run(String(body.body ?? ''), body.updated_by ?? null);
    bump();
    return { version };
  },
  'DELETE /api/groceries/:id': ({ id, actor }) => { softDelete(actor, 'groceries', id); bump(); },
  'POST /api/groceries/clear-done': ({ actor }) => {
    const done = db.prepare('SELECT * FROM groceries WHERE done = 1 AND deleted_at IS NULL').all();
    db.prepare("UPDATE groceries SET deleted_at = datetime('now') WHERE done = 1 AND deleted_at IS NULL").run();
    if (done.length) log(actor, 'list', 'delete', `cleared ${done.length} checked-off item${done.length === 1 ? '' : 's'}: ${done.map(g => g.name).join(', ')}`, { data: done });
    bump();
  },

  'POST /api/games': ({ body, actor }) => {
    const n = gameName(body);
    const lib = libraryGame(n);
    const icon = GAME_ICONS[body.icon] ? body.icon : guessIcon(n);
    const { lastInsertRowid } = db.prepare('INSERT INTO games (name, scoring, low_wins, target, icon, icon_by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(n, (body.scoring ?? lib?.[2]) === 'win' ? 'win' : 'points', (body.low_wins ?? lib?.[3]) ? 1 : 0,
        Math.max(0, Math.round(Number(body.target ?? lib?.[4]) || 0)), icon, GAME_ICONS[body.icon] ? 'you' : 'guess');
    const id = Number(lastInsertRowid);
    logRow(actor, 'add', 'added', 'games', id);
    if (!GAME_ICONS[body.icon]) queueIcon(id);
    bump();
    return { ...state(actor), added: id };
  },
  // icon: a name sets it by hand, 'auto' hands it back to the model.
  'PATCH /api/games/:id': ({ id, body, actor }) => {
    const before = row('games', id);
    if (!before) throw Object.assign(new Error('No such game'), { code: 400 });
    const n = gameName(body, before);
    const hand = GAME_ICONS[body.icon] ? body.icon : null;
    const repick = body.icon === 'auto' || (!hand && before.icon_by !== 'you' && n !== before.name);
    db.prepare('UPDATE games SET name = ?, scoring = ?, low_wins = ?, target = ?, icon = ?, icon_by = ? WHERE id = ?')
      .run(n, body.scoring === 'win' ? 'win' : 'points', body.low_wins ? 1 : 0, Math.max(0, Math.round(Number(body.target) || 0)),
        hand || (repick ? guessIcon(n) : before.icon), hand ? 'you' : repick ? 'guess' : before.icon_by, id);
    log(actor, 'games', 'edit', `edited the game ${DESCRIBE.games(row('games', id))}`, { table: 'games', id, data: { before } });
    if (repick) queueIcon(id);
    bump();
  },
  'DELETE /api/games/:id': ({ id, actor }) => {
    softDelete(actor, 'games', id);
    // Same timestamp as the game, so restoring the game brings exactly these back.
    db.prepare('UPDATE plays SET deleted_at = ? WHERE game_id = ? AND deleted_at IS NULL').run(row('games', id).deleted_at, id);
    bump();
  },
  // Points games send their rounds and the winner is worked out here; win-only games send the winner.
  'POST /api/plays': ({ body, actor }) => {
    const game = db.prepare('SELECT * FROM games WHERE id = ? AND deleted_at IS NULL').get(Number(body.game_id));
    if (!game) throw Object.assign(new Error('Pick a game'), { code: 400 });
    const ids = people().map(p => p.id);
    let winner = body.winner == null ? null : Number(body.winner), rounds = null;
    if (game.scoring === 'points') {
      rounds = (body.rounds || []).map(r => Object.fromEntries(ids.map(id => [id, Number(r[id]) || 0])))
        .filter(r => Object.values(r).some(Boolean));
      if (!rounds.length) throw Object.assign(new Error('Enter some points first'), { code: 400 });
      const total = id => rounds.reduce((a, r) => a + r[id], 0);
      const best = (game.low_wins ? Math.min : Math.max)(...ids.map(total));
      const top = ids.filter(id => total(id) === best);
      winner = top.length === 1 ? top[0] : null;
    } else if (winner != null && !ids.includes(winner)) throw Object.assign(new Error('Pick who won'), { code: 400 });
    // How long it took, if the scorer timed it; anything over six hours is a sheet left open overnight.
    const secs = Math.round(Number(body.duration) || 0);
    const { lastInsertRowid } = db.prepare('INSERT INTO plays (game_id, date, winner, rounds, duration) VALUES (?, ?, ?, ?, ?)')
      .run(game.id, body.date || localDate(), winner, rounds && JSON.stringify(rounds), secs > 0 && secs < 6 * 3600 ? secs : null);
    logRow(actor, 'add', 'recorded', 'plays', Number(lastInsertRowid));
    bump();
    return { ...state(actor), added: Number(lastInsertRowid) };
  },
  'DELETE /api/plays/:id': ({ id, actor }) => { softDelete(actor, 'plays', id); bump(); },

  'POST /api/receipts/scan': async ({ body }) => {
    const b64 = String(body.image || '').replace(/^data:image\/\w+;base64,/, '');
    if (!b64) throw Object.assign(new Error('image required'), { code: 400 });
    const file = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}.jpg`;
    fs.writeFileSync(path.join(RECEIPTS, file), Buffer.from(b64, 'base64'));
    const t = Date.now();
    // Test hook for UI captures: a canned result instead of a minute on the model.
    const result = process.env.SCAN_FIXTURE
      ? await new Promise(r => setTimeout(() => r(JSON.parse(fs.readFileSync(process.env.SCAN_FIXTURE, 'utf8'))), 4000))
      : await scanReceipt(b64);
    if (!result.items.every(i => i.assign)) result.items = await sortItems(result.items, { scanner: Number(body.scanner) || null });
    console.log(`scanned ${file} in ${((Date.now() - t) / 1000).toFixed(1)}s: ${result.merchant} $${result.total}`);
    return { receipt: file, seconds: (Date.now() - t) / 1000, ...result };
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p.startsWith('/api/')) {
      for (const [key, fn] of Object.entries(routes)) {
        const [method, pattern] = key.split(' ');
        if (method !== req.method) continue;
        const re = new RegExp('^' + pattern.replace(':id', '(\\d+)') + '$');
        const m = p.match(re);
        if (!m) continue;
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
        // Who did it, for the history log. Clients send the person picked on that phone.
        const actor = Number(req.headers['x-person']) || null;
        const out = await fn({ body, id: m[1] && Number(m[1]), query: url.searchParams, actor });
        return send(res, 200, out ?? state(actor));
      }
      return send(res, 404, { error: 'not found' });
    }
    // Calendar feeds. The only thing meant to be reachable from outside the tailnet (see CAL_URL).
    if (p.startsWith('/cal/') && req.method === 'GET') {
      const ics = calendarFeed(path.basename(p, '.ics'));
      // Which calendar app fetched which feed (never the token), to tell whether subscriptions are landing.
      console.log(`${new Date().toISOString()} cal ${ics ? ics.match(/X-WR-CALNAME:(.*)\r/)[1] : '404'} ${req.headers['user-agent'] || '-'}`);
      if (!ics) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end(ics);
    }
    if (p.startsWith('/receipts/')) {
      const f = path.join(RECEIPTS, path.basename(p));
      if (fs.existsSync(f)) return send(res, 200, fs.readFileSync(f), 'image/jpeg');
      return send(res, 404, 'not found', 'text/plain');
    }
    const f = path.join(PUBLIC, p === '/' ? 'index.html' : path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (f.startsWith(PUBLIC) && fs.existsSync(f) && fs.statSync(f).isFile())
      return send(res, 200, fs.readFileSync(f), MIME[path.extname(f)] || 'application/octet-stream');
    send(res, 404, 'not found', 'text/plain');
  } catch (err) {
    console.error(req.method, p, err.message);
    send(res, err.code === 400 ? 400 : 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => console.log(`Roomies on http://${HOST}:${PORT} (vision: ${VISION_MODEL})`));
