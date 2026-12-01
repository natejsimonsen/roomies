// Roomies: shared expenses + grocery list. Zero dependencies (Node 22+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '0.0.0.0';
const OLLAMA = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';
const VISION_MODEL = process.env.VISION_MODEL || 'gemma4:12b';
const DATA = path.join(__dirname, 'data');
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
`);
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
  for (const e of db.prepare('SELECT amount_cents, paid_by, shares FROM expenses').all()) {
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

function state() {
  return {
    version,
    people: people(),
    balances: balances(),
    expenses: db.prepare('SELECT * FROM expenses ORDER BY date DESC, id DESC LIMIT 200').all()
      .map(e => ({ ...e, shares: JSON.parse(e.shares), items: e.items ? JSON.parse(e.items) : null })),
    groceries: db.prepare(`SELECT * FROM groceries
      WHERE done = 0 OR done_at > datetime('now', '-2 days')
      ORDER BY done, id DESC`).all(),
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
  required: ['merchant', 'date', 'items', 'total'],
};

async function scanReceipt(b64) {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(180_000),
    body: JSON.stringify({
      model: VISION_MODEL,
      stream: false,
      think: false,
      format: RECEIPT_SCHEMA,
      options: { temperature: 0 },
      keep_alive: '15m',
      messages: [{
        role: 'user',
        content: 'Read this store receipt. Extract the merchant name, the purchase date (YYYY-MM-DD), every line item with its final price in dollars (expand abbreviated item names into plain English where obvious), the subtotal, the tax, and the grand total actually charged. Use numbers, not strings, for prices. If something is unreadable, make your best guess.',
        images: [b64],
      }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`);
  const out = await res.json();
  return JSON.parse(out.message.content);
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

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
    if (!body.description?.trim() || !(amount > 0)) throw Object.assign(new Error('description and amount required'), { code: 400 });
    const ids = people().map(p => p.id);
    let shares;
    if (body.split === 'custom' && body.shares) {
      shares = Object.fromEntries(Object.entries(body.shares).map(([k, v]) => [k, cents(v)]));
      const sum = Object.values(shares).reduce((a, b) => a + b, 0);
      if (sum !== amount) throw Object.assign(new Error(`shares add up to ${sum / 100}, not ${amount / 100}`), { code: 400 });
    } else if (body.split && body.split !== 'even') {
      shares = { [body.split]: amount }; // entirely for one person
    } else {
      shares = evenShares(amount, ids);
    }
    db.prepare(`INSERT INTO expenses (description, amount_cents, paid_by, shares, kind, date, receipt, items)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      body.description.trim(), amount, Number(body.paid_by), JSON.stringify(shares),
      body.kind === 'settle' ? 'settle' : 'expense',
      body.date || new Date().toISOString().slice(0, 10),
      body.receipt || null, body.items ? JSON.stringify(body.items) : null);
    bump();
  },

  'DELETE /api/expenses/:id': ({ id }) => { db.prepare('DELETE FROM expenses WHERE id = ?').run(id); bump(); },

  'POST /api/groceries': ({ body }) => {
    const names = String(body.name || '').split(/\n|,/).map(s => s.trim()).filter(Boolean);
    const ins = db.prepare('INSERT INTO groceries (name, added_by) VALUES (?, ?)');
    for (const n of names) ins.run(n, body.added_by ?? null);
    bump();
  },
  'PATCH /api/groceries/:id': ({ id, body }) => {
    db.prepare(`UPDATE groceries SET done = ?, done_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?`)
      .run(body.done ? 1 : 0, body.done ? 1 : 0, id);
    bump();
  },
  'DELETE /api/groceries/:id': ({ id }) => { db.prepare('DELETE FROM groceries WHERE id = ?').run(id); bump(); },
  'POST /api/groceries/clear-done': () => { db.prepare('DELETE FROM groceries WHERE done = 1').run(); bump(); },

  'POST /api/receipts/scan': async ({ body }) => {
    const b64 = String(body.image || '').replace(/^data:image\/\w+;base64,/, '');
    if (!b64) throw Object.assign(new Error('image required'), { code: 400 });
    const file = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}.jpg`;
    fs.writeFileSync(path.join(RECEIPTS, file), Buffer.from(b64, 'base64'));
    const t = Date.now();
    const result = await scanReceipt(b64);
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

server.listen(PORT, HOST, () => {
  const nets = Object.values(require('node:os').networkInterfaces()).flat()
    .filter(i => i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}`);
  console.log(`Roomies on http://localhost:${PORT}  ${nets.join('  ')}  (vision: ${VISION_MODEL})`);
});
