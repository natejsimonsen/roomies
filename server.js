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
if (!db.prepare("SELECT 1 FROM pragma_table_info('expenses') WHERE name = 'recurring_id'").get())
  db.exec('ALTER TABLE expenses ADD COLUMN recurring_id INTEGER');
// A charge stays outstanding until someone marks it paid; only outstanding charges count toward the balance.
if (!db.prepare("SELECT 1 FROM pragma_table_info('expenses') WHERE name = 'paid_at'").get()) {
  db.exec('ALTER TABLE expenses ADD COLUMN paid_at TEXT');
  db.exec("UPDATE expenses SET paid_at = created_at WHERE kind = 'settle'"); // old-style settlements
}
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
    recurring: db.prepare('SELECT * FROM recurring ORDER BY next_date').all().map(r => ({ ...r, shares: JSON.parse(r.shares) })),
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
      recurring: db.prepare('SELECT * FROM recurring ORDER BY next_date').all().map(r => ({ ...r, shares: JSON.parse(r.shares) })),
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
  'PUT /api/notes': ({ body }) => {
    db.prepare("UPDATE notes SET body = ?, updated_by = ?, updated_at = datetime('now') WHERE id = 1")
      .run(String(body.body ?? ''), body.updated_by ?? null);
    bump();
    return { version };
  },
  'DELETE /api/groceries/:id': ({ id }) => { db.prepare('DELETE FROM groceries WHERE id = ?').run(id); bump(); },
  'POST /api/groceries/clear-done': () => { db.prepare('DELETE FROM groceries WHERE done = 1').run(); bump(); },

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
