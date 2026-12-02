// Roomies: shared expenses + grocery list. Zero dependencies (Node 22+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3456);
// Localhost only: phones reach it through `tailscale serve` (HTTPS, tailnet-only).
const HOST = process.env.HOST || '127.0.0.1';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const VISION_MODEL = process.env.VISION_MODEL || 'gemma4:12b';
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
if (db.prepare('SELECT COUNT(*) n FROM people').get().n === 0) {
  const ins = db.prepare('INSERT INTO people (id, name) VALUES (?, ?)');
  ins.run(1, 'Nate');
  ins.run(2, 'Roommate');
}

// Bumped on every write so clients can cheaply poll for changes.
let version = Date.now();
const bump = () => { version++; };

const people = () => db.prepare('SELECT id, name FROM people ORDER BY id').all();

function balances() {
  const ps = people();
  const net = Object.fromEntries(ps.map(p => [p.id, 0])); // + means others owe them
  for (const e of db.prepare('SELECT amount_cents, paid_by, shares FROM expenses WHERE paid_at IS NULL').all()) {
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
  const due = db.prepare('SELECT * FROM recurring WHERE next_date <= ?').all(today);
  if (!due.length) return;
  const ins = db.prepare(`INSERT INTO expenses (description, amount_cents, paid_by, shares, date, recurring_id)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const upd = db.prepare('UPDATE recurring SET next_date = ? WHERE id = ?');
  for (const r of due) {
    let next = r.next_date;
    while (next <= today) {
      ins.run(r.description, r.amount_cents, r.paid_by, r.shares, next, r.id);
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

function state() {
  materializeRecurring();
  return {
    version,
    people: people(),
    balances: balances(),
    expenses: db.prepare('SELECT * FROM expenses ORDER BY paid_at IS NOT NULL, date DESC, id DESC LIMIT 300').all()
      .map(e => ({ ...e, shares: JSON.parse(e.shares), items: e.items ? JSON.parse(e.items) : null })),
    groceries: db.prepare(`SELECT * FROM groceries
      WHERE done = 0 OR done_at > datetime('now', '-2 days')
      ORDER BY done, id DESC`).all(),
    notes: db.prepare('SELECT body, updated_by, updated_at FROM notes WHERE id = 1').get(),
    stickies: db.prepare(`SELECT * FROM stickies ORDER BY due_date IS NULL, due_date, updated_at DESC`).all(),
    house: db.prepare('SELECT address, wifi_ssid, wifi_password, wifi_security FROM house WHERE id = 1').get(),
    recurring: db.prepare('SELECT * FROM recurring ORDER BY next_date').all().map(r => ({ ...r, shares: JSON.parse(r.shares) })),
    games: db.prepare('SELECT * FROM games ORDER BY name COLLATE NOCASE').all(),
    // A year back covers every range the games overview shows.
    plays: db.prepare("SELECT * FROM plays WHERE date >= date('now', 'localtime', '-366 days') ORDER BY date DESC, id DESC").all()
      .map(p => ({ ...p, rounds: p.rounds ? JSON.parse(p.rounds) : null })),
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
    WHERE done = 0 OR done_at > datetime('now', '-2 days') ORDER BY id`).all();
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

const routes = {
  'GET /api/state': () => state(),
  'GET /api/version': () => ({ version }),

  'PUT /api/people': ({ body }) => {
    const upd = db.prepare('UPDATE people SET name = ? WHERE id = ?');
    for (const p of body.people) if (p.name?.trim()) upd.run(p.name.trim(), p.id);
    bump();
  },

  'POST /api/expenses': ({ body }) => {
    const amount = cents(body.amount);
    if (!body.description?.trim() || !(amount > 0)) throw Object.assign(new Error('Description and amount are required'), { code: 400 });
    const shares = sharesFor(body, amount);
    const date = body.date || localDate();
    if (body.repeat === 'weekly' || body.repeat === 'monthly') {
      // The rule creates this expense (and future ones) itself when each date comes due.
      db.prepare(`INSERT INTO recurring (description, amount_cents, paid_by, shares, frequency, day, next_date)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(body.description.trim(), amount, Number(body.paid_by), JSON.stringify(shares),
        body.repeat, Number(date.slice(8, 10)), date);
      materializeRecurring();
      bump();
      return;
    }
    db.prepare(`INSERT INTO expenses (description, amount_cents, paid_by, shares, kind, date, receipt, items)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      body.description.trim(), amount, Number(body.paid_by), JSON.stringify(shares),
      body.kind === 'settle' ? 'settle' : 'expense', date,
      body.receipt || null, body.items ? JSON.stringify(body.items) : null);
    // Whatever the receipt shows was bought comes off the grocery list.
    const got = db.prepare("UPDATE groceries SET done = 1, done_at = datetime('now') WHERE id = ? AND done = 0");
    for (const i of body.items || []) if (i.grocery_id) got.run(i.grocery_id);
    bump();
  },

  // Stopping a recurring bill keeps the expenses it already created.
  'DELETE /api/recurring/:id': ({ id }) => { db.prepare('DELETE FROM recurring WHERE id = ?').run(id); bump(); },

  'PATCH /api/expenses/:id': ({ id, body }) => {
    db.prepare("UPDATE expenses SET paid_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?").run(body.paid ? 1 : 0, id);
    bump();
  },
  // Reconcile: everything outstanding is now paid.
  'POST /api/expenses/settle-all': () => {
    db.prepare("UPDATE expenses SET paid_at = datetime('now') WHERE paid_at IS NULL").run();
    bump();
  },
  'DELETE /api/expenses/:id': ({ id }) => { db.prepare('DELETE FROM expenses WHERE id = ?').run(id); bump(); },

  'POST /api/groceries': ({ body }) => {
    const names = String(body.name || '').split(/\n|,/).map(s => s.trim()).filter(Boolean);
    const ins = db.prepare('INSERT INTO groceries (name, added_by, for_person) VALUES (?, ?, ?)');
    for (const n of names) ins.run(n, body.added_by ?? null, body.for_person ?? null);
    bump();
  },
  'PATCH /api/groceries/:id': ({ id, body }) => {
    if ('for_person' in body) {
      db.prepare('UPDATE groceries SET for_person = ? WHERE id = ?').run(body.for_person ?? null, id);
      bump();
      return;
    }
    db.prepare(`UPDATE groceries SET done = ?, done_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?`)
      .run(body.done ? 1 : 0, body.done ? 1 : 0, id);
    bump();
  },
  'POST /api/stickies': ({ body }) => {
    const text = String(body.body ?? '').trim();
    if (!text) throw Object.assign(new Error('Write something on the note first'), { code: 400 });
    db.prepare('INSERT INTO stickies (body, color, author, due_date) VALUES (?, ?, ?, ?)').run(
      text, STICKY_COLORS.includes(body.color) ? body.color : 'yellow', body.author ?? null, body.due_date || null);
    bump();
  },
  'PATCH /api/stickies/:id': ({ id, body }) => {
    const text = String(body.body ?? '').trim();
    if (!text) throw Object.assign(new Error('Write something on the note first'), { code: 400 });
    db.prepare("UPDATE stickies SET body = ?, color = ?, due_date = ?, updated_at = datetime('now') WHERE id = ?").run(
      text, STICKY_COLORS.includes(body.color) ? body.color : 'yellow', body.due_date || null, id);
    bump();
  },
  'DELETE /api/stickies/:id': ({ id }) => { db.prepare('DELETE FROM stickies WHERE id = ?').run(id); bump(); },
  'PUT /api/house': ({ body }) => {
    const sec = ['WPA', 'WEP', 'nopass'].includes(body.wifi_security) ? body.wifi_security : 'WPA';
    db.prepare('UPDATE house SET address = ?, wifi_ssid = ?, wifi_password = ?, wifi_security = ? WHERE id = 1')
      .run(String(body.address ?? '').trim(), String(body.wifi_ssid ?? '').trim(), String(body.wifi_password ?? ''), sec);
    bump();
  },
  'PUT /api/notes': ({ body }) => {
    db.prepare("UPDATE notes SET body = ?, updated_by = ?, updated_at = datetime('now') WHERE id = 1")
      .run(String(body.body ?? ''), body.updated_by ?? null);
    bump();
    return { version };
  },
  'DELETE /api/groceries/:id': ({ id }) => { db.prepare('DELETE FROM groceries WHERE id = ?').run(id); bump(); },
  'POST /api/groceries/clear-done': () => { db.prepare('DELETE FROM groceries WHERE done = 1').run(); bump(); },

  'POST /api/games': ({ body }) => {
    const n = String(body.name ?? '').trim();
    if (!n) throw Object.assign(new Error('Give the game a name'), { code: 400 });
    db.prepare('INSERT INTO games (name, scoring, low_wins) VALUES (?, ?, ?)')
      .run(n, body.scoring === 'win' ? 'win' : 'points', body.low_wins ? 1 : 0);
    bump();
  },
  'PATCH /api/games/:id': ({ id, body }) => {
    const n = String(body.name ?? '').trim();
    if (!n) throw Object.assign(new Error('Give the game a name'), { code: 400 });
    db.prepare('UPDATE games SET name = ?, scoring = ?, low_wins = ? WHERE id = ?')
      .run(n, body.scoring === 'win' ? 'win' : 'points', body.low_wins ? 1 : 0, id);
    bump();
  },
  'DELETE /api/games/:id': ({ id }) => {
    db.prepare('DELETE FROM plays WHERE game_id = ?').run(id);
    db.prepare('DELETE FROM games WHERE id = ?').run(id);
    bump();
  },
  // Points games send their rounds and the winner is worked out here; win-only games send the winner.
  'POST /api/plays': ({ body }) => {
    const game = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(body.game_id));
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
    db.prepare('INSERT INTO plays (game_id, date, winner, rounds) VALUES (?, ?, ?, ?)')
      .run(game.id, body.date || localDate(), winner, rounds && JSON.stringify(rounds));
    bump();
  },
  'DELETE /api/plays/:id': ({ id }) => { db.prepare('DELETE FROM plays WHERE id = ?').run(id); bump(); },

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
        const out = await fn({ body, id: m[1] && Number(m[1]) });
        return send(res, 200, out ?? state());
      }
      return send(res, 404, { error: 'not found' });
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
