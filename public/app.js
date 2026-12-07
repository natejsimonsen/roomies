const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = c => (c < 0 ? '−' : '') + '$' + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date().toLocaleDateString('en-CA');
const ord = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
const icon = id => `<svg class="i"><use href="#i-${id}"/></svg>`;
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

let S = null;
let me = Number(store.get('me')) || null;
const person = id => S.people.find(p => p.id === Number(id));
const name = id => person(id)?.name ?? '?';
const other = () => S.people.find(p => p.id !== me) || S.people[1];
const needsSetup = () => S.people.some(p => p.name === 'Roommate');
// People wording lives here so every screen says the same thing: the current user is
// always "You"/"you", the roommate is always their name.
// A null id means "whoever is holding the phone" (first run, before anyone is picked).
const isMe = id => id == null || Number(id) === me;
const who = (id, cap = false) => isMe(id) ? (cap ? 'You' : 'you') : name(id);
const does = (id, verb, cap = true) => `${who(id, cap)} ${isMe(id) ? verb : verb + 's'}`; // "You owe" / "Hudson owes"
const charging = (payer, debtor) => `${who(payer, true)}${isMe(payer) ? "'re" : ' is'} charging ${who(debtor)}`;
// 1-based position in S.people; the stylesheet colors [data-person] per person.
const pnum = id => S.people.findIndex(p => p.id === Number(id)) + 1;
// Current user first, so pickers always read "You · Hudson".
const peopleMeFirst = () => [...S.people].sort((a, b) => isMe(b.id) - isMe(a.id));

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-person': me ?? '' }, body: body && JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error || res.statusText);
  return out;
}
async function act(method, url, body) { S = await api(method, url, body); render(); }

let toastTimer;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (undo ? '<button>Undo</button>' : '');
  if (undo) t.querySelector('button').onclick = () => { t.classList.remove('show'); undo(); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), undo ? 4000 : 2200);
}

function ago(sqlTime) {
  if (!sqlTime) return '';
  const s = (Date.now() - new Date(sqlTime.replace(' ', 'T') + 'Z')) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// ---------- rendering ----------
const TITLES = { list: 'List', money: 'Money', scan: 'Scan', notes: 'Notes', home: 'Home', games: 'Games', history: 'History', shop: 'Shopping', meals: 'Meals', chores: 'Chores' };

function render() {
  $('#who .avatar-btn').textContent = me ? name(me)[0].toUpperCase() : '?';
  if (me) $('#who .avatar-btn').dataset.person = pnum(me); else delete $('#who .avatar-btn').dataset.person;
  $('#who-name').textContent = me ? name(me) : 'You';
  renderGroceries();
  renderShop();
  renderMoney();
  renderNotes();
  renderHouse();
  renderDj();
  renderGames();
  renderMeals();
  renderChores();
  if ($('#tab-history').classList.contains('active')) loadHistory(true);
}

function renderGroceries() {
  const o = other();
  const forMe = store.get('for') ?? 'me';
  $('#for-picker').innerHTML = pills('for', [['me', who(me, true)], ['both', 'Shared'], ['them', who(o.id, true)]], forMe);

  const open = byAisle(S.groceries.filter(g => !g.done));
  const done = S.groceries.filter(g => g.done);
  $('#start-shop').hidden = !open.length;
  const groups = [
    [does(me, 'want'), open.filter(g => g.for_person === me), pnum(me)],
    ['Shared', open.filter(g => g.for_person == null), 0],
    [does(o.id, 'want'), open.filter(g => g.for_person === o.id), pnum(o.id)],
  ];
  const row = g => `
    <div class="row ${g.done ? 'done' : ''} ${g.id === lastAdded ? 'enter' : ''}" data-id="${g.id}">
      <input type="checkbox" class="input" ${g.done ? 'checked' : ''} aria-label="Got ${esc(g.name)}">
      <div class="grow"><div class="name">${esc(g.name)}</div>
        ${g.added_by && g.added_by !== me && g.for_person !== g.added_by ? `<div class="sub">added by ${esc(who(g.added_by))}</div>` : ''}</div>
      <button class="btn x" data-variant="ghost" data-size="icon-sm" aria-label="Remove ${esc(g.name)}">${icon('x')}</button>
    </div>`;
  $('#grocery-groups').innerHTML = groups.filter(([, items]) => items.length).map(([title, items, n]) => `
    <div class="group"${n ? ` data-person="${n}"` : ''}>
      <div class="group-head"><h2>${esc(title)}</h2><span class="count">${items.length}</span></div>
      <div class="list">${items.map(row).join('')}</div>
    </div>`).join('') + (done.length ? `
    <div class="group">
      <div class="done-head group-head"><h2>Got it</h2>
        <button id="clear-done" class="btn" data-variant="ghost" data-size="sm">Clear</button></div>
      <div class="list">${done.map(row).join('')}</div>
    </div>` : '');
  $('#grocery-empty').hidden = S.groceries.length > 0 || S.restock.length > 0;
  lastAdded = null;

  // Things you usually buy that are about due again (the server works out the rhythm).
  $('#restock').hidden = !S.restock.length;
  $('#restock-list').innerHTML = S.restock.map(r => `
    <div class="row restock-row" data-name="${esc(r.name)}"${r.for_person ? ` data-person="${pnum(r.for_person)}"` : ''}>
      <span class="ico">${icon('repeat')}</span>
      <div class="grow"><div class="name">${esc(r.name)}</div>
        <div class="sub">${r.for_person ? `For ${esc(who(r.for_person))} · ` : ''}Every ${everyDays(r.every)} · last ${r.since} days ago</div></div>
      <button class="btn x restock-skip" data-variant="ghost" data-size="icon-sm" aria-label="Not now: ${esc(r.name)}" title="Not now">${icon('x')}</button>
      <button class="btn restock-add" data-variant="outline" data-size="icon-sm" aria-label="Add ${esc(r.name)} to the list" title="Add to the list">${icon('plus')}</button>
    </div>`).join('');
}
const everyDays = n => n === 1 ? 'day' : n === 7 ? 'week' : n % 7 === 0 && n < 35 ? `${n / 7} weeks` : `${n} days`;

// Store walking order; the server picks each item's aisle (a quick guess, then the local model).
const aisleRank = g => { const i = S.aisles.indexOf(g.aisle); return i < 0 ? S.aisles.length : i; };
const byAisle = items => [...items].sort((a, b) => aisleRank(a) - aisleRank(b) || b.id - a.id);

// Shopping: every open item grouped by aisle. Whose it is shows as the checkbox color and a "for" line.
function renderShop() {
  const open = byAisle(S.groceries.filter(g => !g.done));
  const done = S.groceries.filter(g => g.done);
  const aisles = [...new Set(open.map(g => g.aisle || 'Other'))];
  const row = g => `
    <div class="row ${g.done ? 'done' : ''}" data-id="${g.id}"${g.for_person ? ` data-person="${pnum(g.for_person)}"` : ''}>
      <input type="checkbox" class="input" ${g.done ? 'checked' : ''} aria-label="Got ${esc(g.name)}">
      <button type="button" class="grow shop-item" aria-label="${esc(g.name)}, ${esc(g.aisle || 'Other')}. Change aisle">
        <span class="name">${esc(g.name)}</span>
        ${g.for_person ? `<span class="sub">for ${esc(who(g.for_person))}</span>` : ''}
      </button>
    </div>`;
  $('#shop-groups').innerHTML = aisles.map(a => {
    const items = open.filter(g => (g.aisle || 'Other') === a);
    return `<div class="group">
      <div class="group-head"><h2>${esc(a)}</h2><span class="count">${items.length}</span></div>
      <div class="list">${items.map(row).join('')}</div>
    </div>`;
  }).join('') + (done.length ? `
    <div class="group">
      <div class="group-head"><h2>In the cart</h2><span class="count">${done.length}</span></div>
      <div class="list">${done.map(row).join('')}</div>
    </div>` : '');
  $('#shop-empty').hidden = open.length > 0;
}

const fmtDay = d => new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// What a charge means between the two of us: the non-payer owes their share to the payer.
function charge(e) {
  const debtor = S.people.find(p => p.id !== e.paid_by);
  const owed = e.shares[debtor.id] ?? 0;
  return { debtor, owed, mine: e.paid_by === me ? owed : -owed };
}

function chargeRow(e) {
  const { debtor, owed, mine } = charge(e);
  const paid = !!e.paid_at;
  const line = `${esc(who(e.paid_by, true))} charged ${esc(who(debtor.id))}`;
  const sub = paid ? `${line} · paid ${fmtDay(e.paid_at.slice(0, 10))}` : `${line} · ${fmtDay(e.date)}`;
  return `<div class="row expense ${paid ? 'paid' : ''}" data-id="${e.id}" data-person="${pnum(e.paid_by)}">
    <span class="ico">${icon(e.recurring_id ? 'repeat' : e.receipt ? 'receipt' : 'wallet')}</span>
    <div class="grow"><div class="name">${esc(e.description)}</div><div class="sub">${sub}</div></div>
    <div class="amt"><span class="${paid ? '' : mine > 0 ? 'pos' : mine < 0 ? 'neg' : ''}">${owed ? (mine > 0 ? '+' : '−') + money(owed) : money(0)}</span>
      <div class="sub">of ${money(e.amount_cents)}</div></div>
    ${paid || !owed ? '' : `<button class="btn mark-paid" data-variant="outline" data-size="icon" aria-label="Mark ${esc(e.description)} paid" title="Mark paid">${icon('check')}</button>`}
  </div>`;
}

function renderMoney() {
  const o = other();
  const mine = S.balances[me] ?? 0;
  const unpaid = S.expenses.filter(e => !e.paid_at && charge(e).owed);
  const paid = S.expenses.filter(e => e.paid_at || !charge(e).owed);
  $('#balance').innerHTML = mine === 0
    ? `<div class="label-sm">You and ${esc(o.name)} are</div><div class="big">All square</div>`
    : `<div class="label-sm">${esc(mine > 0 ? `${does(o.id, 'owe')} you` : `${does(me, 'owe')} ${o.name}`)}</div>
       <div class="big ${mine > 0 ? 'owed' : 'owe'}">${money(Math.abs(mine))}</div>
       <div class="label-sm">${unpaid.length} unpaid charge${unpaid.length === 1 ? '' : 's'}</div>
       ${mine < 0 ? `<button type="button" id="zelle-pay" class="btn zelle-pay">${icon('send')}Pay with Zelle</button>` : ''}`;
  $('#new-expense-label').textContent = `Charge ${o.name}`;
  $('#settle').disabled = !unpaid.length;

  $('#recurring').hidden = !S.recurring.length;
  const monthly = S.recurring.reduce((a, r) => a + (r.frequency === 'monthly' ? r.amount_cents : Math.round(r.amount_cents * 52 / 12)), 0);
  $('#recurring-total').textContent = S.recurring.length ? `≈ ${money(monthly)}/mo` : '';
  $('#recurring-list').innerHTML = S.recurring.map(r => `<div class="row recurring-row" data-id="${r.id}" data-person="${pnum(r.paid_by)}">
      <span class="ico">${icon('repeat')}</span>
      <div class="grow"><div class="name">${esc(r.description)}</div>
        <div class="sub">${esc(does(r.paid_by, 'charge'))} ${esc(who(S.people.find(p => p.id !== r.paid_by).id))} · ${r.frequency === 'monthly' ? `monthly, ${ord(r.day)}` : `weekly, ${new Date(r.next_date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' })}`}</div></div>
      <div class="amt">${money(r.amount_cents)}<div class="sub">next ${fmtDay(r.next_date)}</div></div>
    </div>`).join('');

  $('#unpaid-group').hidden = !unpaid.length;
  $('#unpaid-count').textContent = unpaid.length;
  $('#unpaid-list').innerHTML = unpaid.map(chargeRow).join('');
  $('#paid-group').hidden = !paid.length;
  $('#paid-list').innerHTML = paid.map(chargeRow).join('');
  $('#expense-empty').hidden = S.expenses.length > 0 || S.recurring.length > 0;
}

// ---------- home info (address + wifi) ----------
async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); }
  catch { // older iOS / non-secure contexts
    const t = Object.assign(document.createElement('textarea'), { value: text });
    t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  toast(`${label} copied`);
}

// Standard Wi-Fi join payload that iOS and Android cameras understand.
const wifiEsc = v => String(v).replace(/([\\;,:"])/g, '\\$1');
function wifiQr(h) {
  if (typeof qrcode !== 'function' || !h.wifi_ssid) return '';
  const qr = qrcode(0, 'M');
  qr.addData(`WIFI:T:${h.wifi_security};S:${wifiEsc(h.wifi_ssid)};${h.wifi_security === 'nopass' ? '' : `P:${wifiEsc(h.wifi_password)};`};`);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: `QR code to join ${h.wifi_ssid}` });
}

function renderHouse() {
  const h = S.house;
  const copyBtn = (field, label) => `<button class="btn copy" data-variant="outline" data-size="icon" data-copy="${field}" aria-label="Copy ${label}" title="Copy ${label}">${icon('copy')}</button>`;
  if (!h.address && !h.wifi_ssid) {
    $('#house').innerHTML = `<button class="house-empty" id="house-add">${icon('home')}<span><strong>Add your address and Wi-Fi</strong>
      <span class="muted small">So it's one tap to copy, and guests can scan to join.</span></span></button>`;
    $('#house-edit').hidden = true;
    return;
  }
  $('#house-edit').hidden = false;
  $('#house').innerHTML = (h.address ? `<div class="card house-card">
      <div class="house-row"><span class="ico">${icon('map')}</span>
        <div class="grow"><div class="house-label">Address</div><div class="house-value address">${esc(h.address)}</div></div>
        ${copyBtn('address', 'address')}</div>
      <a class="btn maps" data-variant="ghost" data-size="sm" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(h.address)}" target="_blank" rel="noopener">Open in Google Maps</a>
    </div>` : '')
    + (h.wifi_ssid ? `<div class="card house-card wifi">
      <div class="wifi-info">
        <div class="house-row"><span class="ico">${icon('wifi')}</span>
          <div class="grow"><div class="house-label">Wi-Fi network</div><div class="house-value">${esc(h.wifi_ssid)}</div></div>
          ${copyBtn('wifi_ssid', 'network name')}</div>
        ${h.wifi_security === 'nopass' ? '<p class="muted small">Open network, no password.</p>' : `<div class="house-row">
          <div class="grow"><div class="house-label">Password</div><div class="house-value password">${esc(h.wifi_password)}</div></div>
          ${copyBtn('wifi_password', 'password')}</div>`}
      </div>
      <figure class="qr"><div class="qr-tile">${wifiQr(h)}</div><figcaption>Scan with a phone camera to join</figcaption></figure>
    </div>` : '');
}

// House DJ: anyone on the house Wi-Fi scans to open it and queue songs.
function renderDj() {
  const url = S.housedj_url;
  $('.housedj').hidden = !url;
  if (!url || $('#housedj').dataset.url === url) return;
  $('#housedj').dataset.url = url;
  let qr = '';
  if (typeof qrcode === 'function') {
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    qr = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: 'QR code to open House DJ' });
  }
  $('#housedj').innerHTML = `<div class="card house-card wifi">
      <div class="wifi-info">
        <div class="house-row"><span class="ico">${icon('music')}</span>
          <div class="grow"><div class="house-value">Queue songs on the speaker</div>
            <div class="muted small">Pair over Bluetooth and press play, or add songs from the app. Works on the house Wi-Fi.</div></div></div>
        <div class="dj-links">
          <a class="btn" href="${esc(url)}" target="_blank" rel="noopener">${icon('music')}Open House DJ</a>
          <a class="btn" data-variant="outline" href="${esc(new URL('android', url).href)}" rel="noopener">${icon('download')}Android app</a>
        </div>
      </div>
      <figure class="qr"><div class="qr-tile">${qr}</div><figcaption>Scan with a phone camera to join</figcaption></figure>
    </div>`;
}

$('#house').addEventListener('click', e => {
  if (e.target.closest('#house-add')) return openHouse();
  const b = e.target.closest('[data-copy]');
  if (b) copyText(S.house[b.dataset.copy], { address: 'Address', wifi_ssid: 'Network name', wifi_password: 'Password' }[b.dataset.copy]);
});
function openHouse() {
  const f = $('#house-form'), h = S.house;
  f.address.value = h.address; f.wifi_ssid.value = h.wifi_ssid; f.wifi_password.value = h.wifi_password;
  $('#h-sec').innerHTML = pills('wifi_security', [['WPA', 'WPA/WPA2/WPA3'], ['WEP', 'WEP'], ['nopass', 'No password']], h.wifi_security);
  const d = $('#house-dialog');
  d.onclose = async () => {
    if (d.returnValue !== 'save') return;
    await act('PUT', '/api/house', { address: f.address.value, wifi_ssid: f.wifi_ssid.value, wifi_password: f.wifi_password.value, wifi_security: f.wifi_security.value });
    toast('Home info saved');
  };
  d.returnValue = '';
  d.showModal();
}

// ---------- house rules: quiet hours ----------
// Sun-Thu nights are quiet 11 PM-7 AM; Fri and Sat nights 1 AM-7:45 AM.
function quietNight(day) { // the quiet stretch for the night that begins on `day`
  const at = (dd, h, m) => { const d = new Date(day); d.setDate(d.getDate() + dd); d.setHours(h, m, 0, 0); return d; };
  const weekend = day.getDay() === 5 || day.getDay() === 6;
  return weekend ? [at(1, 1, 0), at(1, 7, 45)] : [at(0, 23, 0), at(1, 7, 0)];
}
const quietClock = d => d.toLocaleTimeString([], { hour: 'numeric', minute: d.getMinutes() ? '2-digit' : undefined });
function renderQuiet() {
  const now = new Date(), midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  const nights = [-1, 0, 1].map(dd => { const d = new Date(midnight); d.setDate(d.getDate() + dd); return quietNight(d); });
  const cur = nights.find(([a, b]) => now >= a && now < b);
  const next = nights.find(([a]) => a > now);
  const q = $('#quiet');
  q.classList.toggle('on', !!cur);
  q.innerHTML = `<span class="ico">${icon('moon')}</span>
    <div class="grow"><div class="name">Quiet hours <span class="quiet-status">${cur ? `On till ${quietClock(cur[1])}` : `From ${quietClock(next[0])}`}</span></div>
      <div class="sub">Sun–Thu nights, 11 PM – 7 AM<br>Fri &amp; Sat nights, 1 AM – 7:45 AM</div></div>`;
}
renderQuiet();
setInterval(renderQuiet, 60000);
$('#house-edit').onclick = openHouse;

// ---------- notifications (ntfy) ----------
const NTFY_STORE = { ios: ['App Store', 'https://apps.apple.com/app/ntfy/id1625396347'], android: ['Google Play', 'https://play.google.com/store/apps/details?id=io.heckel.ntfy'] };
const platform = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : null;
async function openNotify() {
  if (!me) return openWho();
  const d = $('#notify-dialog');
  const other = S.people.find(p => !isMe(p.id));
  $('#notify-sub').textContent = `This phone hears when ${who(other?.id)} adds a note or pays you by Zelle, and at 9 AM when a note's reminder or one of your chores is due.`;
  $('#notify-body').innerHTML = `<p class="muted small">Loading…</p>`;
  d.showModal();
  let n;
  try { n = await api('GET', `/api/notify?click=${encodeURIComponent(location.origin)}`); }
  catch (err) { $('#notify-body').innerHTML = `<p class="muted small">${esc(err.message)}</p>`; return; }
  const os = platform(), stores = os ? [NTFY_STORE[os]] : Object.values(NTFY_STORE);
  const host = new URL(n.server).host;
  $('#notify-body').innerHTML = `<ol class="ntfy-steps">
    <li><strong>Get the free ntfy app</strong>
      <p>It delivers the notifications. No account needed.</p>
      <div class="ntfy-actions">${stores.map(([label, url]) => `<a class="btn" data-variant="outline" href="${url}" target="_blank" rel="noopener">${label}</a>`).join('')}</div></li>
    <li><strong>Subscribe to your topic</strong>
      <p>${os === 'android' ? 'Tap below to subscribe in ntfy. Or open ntfy, tap +, and paste the topic.' : 'Copy the topic, then open ntfy, tap +, paste it and tap Subscribe.'}</p>
      ${os === 'android' ? `<div class="ntfy-actions"><a class="btn" href="ntfy://${host}/${n.topic}?display=Roomies">Subscribe in ntfy</a></div>` : ''}
      <div class="ntfy-topic"><code>${esc(n.topic)}</code><button type="button" class="btn copy" data-variant="outline" data-size="icon" data-ntfy-copy aria-label="Copy topic" title="Copy topic">${icon('copy')}</button></div></li>
    <li><strong>Send yourself a test</strong>
      <p>If it shows up, you're set.</p>
      <div class="ntfy-actions"><button type="button" class="btn" data-variant="outline" data-ntfy-test>Send a test</button></div></li>
  </ol>`;
  $('[data-ntfy-copy]').onclick = () => copyText(n.topic, 'Topic');
  $('[data-ntfy-test]').onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await api('POST', '/api/notify/test'); toast('Test sent. Check your notifications'); }
    catch (err) { toast(err.message); }
    finally { b.disabled = false; }
  };
}
$('#open-notify').onclick = openNotify;

// ---------- sticky-note board ----------
const STICKY_COLORS = ['yellow', 'pink', 'blue', 'green', 'orange', 'purple'];
const TILTS = [-2.2, 1.6, -1.1, 2.4, -1.8, 1];

function dueLabel(d) {
  const t = today();
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString('en-CA');
  if (d < t) return ['overdue', `Overdue · ${fmtDay(d)}`];
  if (d === t) return ['today', 'Today'];
  if (d === tomorrow) return ['soon', 'Tomorrow'];
  return ['later', new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })];
}
const dueCount = () => S.stickies.filter(n => n.due_date && n.due_date <= today()).length;

function renderNotes() {
  const notes = S.stickies;
  $('#sticky-count').textContent = notes.length ? notes.length : '';
  $('#board').innerHTML = `<button class="sticky-add" id="sticky-add">${icon('plus')}<span>New note</span></button>`
    + notes.map(n => {
      const due = n.due_date && dueLabel(n.due_date);
      return `<button class="sticky" data-id="${n.id}" data-color="${n.color}" style="--tilt:${TILTS[n.id % TILTS.length]}deg"
          aria-label="Note from ${esc(who(n.author))}: ${esc(n.body.slice(0, 80))}">
        <span class="tape" aria-hidden="true"></span>
        ${due ? `<span class="sticky-due ${due[0]}">${icon('bell')}${esc(due[1])}</span>` : ''}
        <span class="sticky-body">${esc(n.body)}</span>
        <span class="sticky-by">— ${esc(who(n.author))} · ${ago(n.updated_at)}</span>
      </button>`;
    }).join('');
  // A dot on the Notes tab when something on the board is due.
  $('[data-tab=notes]').toggleAttribute('data-due', dueCount() > 0);
}

$('#board').addEventListener('click', e => {
  if (e.target.closest('#sticky-add')) return openSticky();
  const el = e.target.closest('.sticky'); if (!el) return;
  openSticky(S.stickies.find(n => n.id === Number(el.dataset.id)));
});

function openSticky(note) {
  const f = $('#sticky-form'), d = $('#sticky-dialog');
  const color = note?.color || STICKY_COLORS[S.stickies.length % STICKY_COLORS.length];
  $('#sticky-title').textContent = note ? `Note from ${who(note.author)}` : 'New note';
  f.body.value = note?.body || '';
  f.due_date.value = note?.due_date || '';
  $('#s-colors').innerHTML = STICKY_COLORS.map(c => `<label class="swatch" data-color="${c}"><input type="radio" name="color" value="${c}" ${c === color ? 'checked' : ''}
    aria-label="${c[0].toUpperCase() + c.slice(1)}"><span></span></label>`).join('');
  $('#s-body').dataset.color = color;
  $('#sticky-delete').hidden = !note;
  $('#sticky-save').textContent = note ? 'Save' : 'Stick it up';
  $('#sticky-error').textContent = '';
  d.returnValue = '';
  d.showModal();
  if (!note) $('#s-body').focus();
  d.onclose = async () => {
    if (d.returnValue === 'delete') {
      await act('DELETE', `/api/stickies/${note.id}`);
      return toast('Note peeled off', () => act('POST', '/api/restore', { table: 'stickies', id: note.id }));
    }
  };
  $('#sticky-save').onclick = async ev => {
    ev.preventDefault();
    const body = { body: f.body.value, color: f.color.value, due_date: f.due_date.value || null, author: me };
    try {
      await act(note ? 'PATCH' : 'POST', note ? `/api/stickies/${note.id}` : '/api/stickies', body);
      d.close('save');
      toast(note ? 'Note updated' : 'Stuck to the board');
    } catch (err) { $('#sticky-error').textContent = err.message; }
  };
}
$('#s-colors').addEventListener('change', e => { $('#s-body').dataset.color = e.target.value; });


// ---------- theme ----------
const THEMES = { system: ['monitor', 'Theme: match system'], light: ['sun', 'Theme: light'], dark: ['moon', 'Theme: dark'] };
function renderThemeToggle() {
  const [ic, label] = THEMES[themePref()] || THEMES.system;
  $('#theme-toggle').innerHTML = icon(ic);
  $('#theme-toggle').setAttribute('aria-label', `${label}. Tap to change.`);
  $('#theme-toggle').title = label;
}
$('#theme-toggle').onclick = () => {
  const order = ['system', 'light', 'dark'];
  const next = order[(order.indexOf(themePref()) + 1) % order.length];
  store.set('theme', next);
  applyTheme();
  renderThemeToggle();
  toast({ system: 'Matching your phone', light: 'Light mode', dark: 'Dark mode' }[next]);
};
renderThemeToggle();

// ---------- tabs ----------
const MODE_HOME = { games: 'list', history: 'home', shop: 'list', meals: 'list' };
function showTab(tab) {
  $$('.tabbar [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === `tab-${tab}`));
  $('#title').textContent = TITLES[tab];
  // Games and History sit outside the tab bar; Done takes you back where they live.
  $('#mode-exit').hidden = !(tab in MODE_HOME);
  document.body.classList.toggle('mode-screen', tab in MODE_HOME);
  document.body.classList.toggle('games-mode', tab === 'games');
  if (tab === 'history' && S) loadHistory(true);
  store.set('tab', tab);
  scrollTo(0, 0);
}
$('#mode-exit').onclick = () => showTab(MODE_HOME[store.get('tab')] || 'list');
$$('.tabbar [data-tab]').forEach(b => b.onclick = () => {
  showTab(b.dataset.tab);
  // The camera button goes straight to the photo picker unless a scan is already running.
  if (b.dataset.tab === 'scan' && scanState !== 'reading') $('#scan-file').click();
});
showTab(store.get('tab') || 'list');

// ---------- groceries ----------
let lastAdded = null;
$('#grocery-form').onsubmit = async e => {
  e.preventDefault();
  const v = $('#grocery-input').value.trim();
  if (!v) return;
  $('#grocery-input').value = '';
  const f = $('#grocery-form').for.value;
  const for_person = f === 'me' ? me : f === 'them' ? other().id : null;
  await act('POST', '/api/groceries', { name: v, added_by: me, for_person });
  lastAdded = Math.max(...S.groceries.map(g => g.id));
  renderGroceries();
};
$('#for-picker').onchange = e => store.set('for', e.target.value);
$('#grocery-groups').onclick = async e => {
  if (e.target.closest('#clear-done')) return act('POST', '/api/groceries/clear-done');
  const row = e.target.closest('.row'); if (!row) return;
  const g = S.groceries.find(x => x.id === Number(row.dataset.id));
  if (e.target.closest('.x')) {
    await act('DELETE', `/api/groceries/${g.id}`);
    toast(`Removed ${g.name}`, () => act('POST', '/api/restore', { table: 'groceries', id: g.id }));
  } else if (e.target.matches('input[type=checkbox]')) {
    await act('PATCH', `/api/groceries/${g.id}`, { done: e.target.checked });
  }
};

$('#restock-list').onclick = async e => {
  const row = e.target.closest('.restock-row'); if (!row) return;
  const r = S.restock.find(x => x.name === row.dataset.name);
  if (e.target.closest('.restock-add')) {
    await act('POST', '/api/groceries', { name: r.name, added_by: me, for_person: r.for_person });
    toast(`Added ${r.name}`);
  } else if (e.target.closest('.restock-skip')) {
    await act('POST', '/api/restock/skip', { name: r.name });
    toast(`Hid ${r.name} for now`);
  }
};

$('#start-shop').onclick = () => showTab('shop');
$('#shop-groups').onclick = async e => {
  const row = e.target.closest('.row'); if (!row) return;
  const g = S.groceries.find(x => x.id === Number(row.dataset.id));
  if (e.target.matches('input[type=checkbox]')) return act('PATCH', `/api/groceries/${g.id}`, { done: e.target.checked });
  if (e.target.closest('.shop-item')) openAisle(g);
};
// The model gets most things right; this is for the ones it doesn't.
function openAisle(g) {
  const d = $('#aisle-dialog');
  $('#aisle-title').textContent = g.name;
  $('#aisle-pills').innerHTML = pills('aisle', S.aisles.map(a => [a, a]), g.aisle);
  $('#aisle-pills').onchange = async e => {
    d.close();
    await act('PATCH', `/api/groceries/${g.id}`, { aisle: e.target.value });
    toast(`Moved to ${e.target.value}`);
  };
  d.showModal();
}

// ---------- expense editor ----------
const dlg = $('#expense-dialog'), form = $('#expense-form');
let draft = {};

const pills = (groupName, options, checked) => options.map(([v, l]) =>
  `<label><input type="radio" name="${groupName}" value="${v}" ${String(v) === String(checked) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('');

function openExpense(prefill = {}) {
  draft = { ...prefill, items: prefill.items?.map(i => ({ ...i })) };
  form.reset();
  $('#expense-error').textContent = '';
  $('#expense-title').textContent = prefill.receipt ? 'Check the receipt' : 'New charge';
  $('#expense-sub').textContent = prefill.receipt ? 'Read from your photo. Fix anything that looks off.' : '';
  form.description.value = prefill.description || '';
  form.amount.value = prefill.amount != null && prefill.amount !== '' ? Number(prefill.amount).toFixed(2) : '';
  form.date.value = prefill.date || today();
  $('#paid-picker').innerHTML = pills('paid_by', peopleMeFirst().map(p => [p.id, who(p.id, true)]), me || S.people[0].id);
  // A sorted receipt splits item by item; Half/All/Custom stay available as overrides.
  const byItem = !!prefill.items?.length && prefill.items.every(i => i.assign);
  $('#split-picker').innerHTML = pills('split', [...(byItem ? [['items', 'By item']] : []), ['even', 'Half'], ['all', 'All of it'], ['custom', 'Custom amount']], byItem ? 'items' : 'even');
  openCats.clear();
  renderItemSplit();
  $('#owe-custom').hidden = true; $('#f-owe').value = '';
  $('#repeat-field').hidden = !!prefill.receipt;
  $('#repeat-picker').innerHTML = pills('repeat', [['once', 'Just once'], ['weekly', 'Every week'], ['monthly', 'Every month']], 'once');
  $('#repeat-hint').textContent = '';
  chargeSummary();

  const warnings = prefill.warnings || [];
  $('#expense-warnings').innerHTML = warnings.map(w => `<div class="warn">${icon('alert')}<span>${esc(w)}</span></div>`).join('')
    + (warnings.length ? `<p class="muted small hint">Check the total against the photo below and fix it above if it's off.</p>` : '');
  const items = prefill.items || [];
  $('#expense-receipt').hidden = !prefill.receipt && !items.length;
  $('#expense-receipt-img').innerHTML = prefill.receipt ? `<a href="/receipts/${prefill.receipt}" target="_blank" aria-label="Open the receipt photo"><img class="receipt-thumb" src="/receipts/${prefill.receipt}" alt="Receipt photo"></a>` : '';
  $('#expense-items').hidden = !items.length;
  $('#expense-items').open = !!warnings.length;
  $('#expense-items summary').textContent = byItem ? 'Receipt totals' : `${items.length} items read from the receipt`;
  $('#expense-items ul').innerHTML = (byItem ? '' : items.map(i => `<li><span>${esc(i.name)}</span><span>$${Number(i.price).toFixed(2)}</span></li>`).join(''))
    + (prefill.subtotal != null ? `<li class="sum"><span>Subtotal</span><span>$${prefill.subtotal.toFixed(2)}</span></li>
      <li class="sum"><span>Tax</span><span>$${prefill.tax.toFixed(2)}</span></li>` : '')
    + (prefill.transcript ? `<li class="sum"><details><summary>What the model read</summary><pre>${esc(prefill.transcript)}</pre></details></li>` : '');
  dlg.showModal();
}
function repeatHint() {
  const r = form.repeat.value, d = form.date.value;
  if (r === 'once' || !d) return $('#repeat-hint').textContent = '';
  const day = new Date(d + 'T12:00');
  const when = r === 'monthly' ? `on the ${ord(day.getDate())} of every month`
    : `every ${day.toLocaleDateString(undefined, { weekday: 'long' })}`;
  $('#repeat-hint').textContent = `Added automatically ${when}, starting ${day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}. Stop it any time from Money.`;
}
// The form is framed as "who is charging whom how much"; this keeps that sentence live.
function chargeTerms() {
  const payer = Number(form.paid_by.value);
  const debtor = S.people.find(p => p.id !== payer);
  const total = Math.round(Number(form.amount.value || 0) * 100);
  const mode = form.split.value;
  const owed = mode === 'all' ? total : mode === 'custom' ? Math.round(Number($('#f-owe').value || 0) * 100)
    : mode === 'items' ? itemOwed(total) : Math.floor(total / 2);
  return { payer, debtor, total, owed, mode };
}
function chargeSummary() {
  const { payer, debtor, total, owed, mode } = chargeTerms();
  $('#owe-label').textContent = `How much ${does(debtor.id, 'owe', false)}`;
  $('#owe-hint').textContent = mode !== 'custom' || !total ? ''
    : owed > total ? `That's more than the ${money(total)} total.`
    : `${does(payer, 'cover')} the other ${money(total - owed)}.`;
  $('#expense-save').textContent = isMe(payer) ? `Charge ${name(debtor.id)}` : 'Save charge';
  const r = form.repeat.value;
  const how = mode === 'items' ? 'By item, tax split the same way' : mode === 'even' ? `Half of ${money(total)}` : mode === 'all' ? `All of ${money(total)}` : `Part of ${money(total)}`;
  const when = r === 'monthly' ? ' · every month' : r === 'weekly' ? ' · every week' : '';
  $('#charge-summary').classList.toggle('is-empty', !total);
  $('#charge-summary').innerHTML = !total
    ? `<span>Enter the total to see what ${esc(does(debtor.id, 'owe', false))}</span>`
    : `<span>${esc(charging(payer, debtor.id))}</span>
    <strong>${money(Math.min(owed, total))}</strong><span class="detail">${how}${when}</span>`;
}
// ---------- receipt items: who each one is for ----------
// Items carry assign = 'shared' | 'payer' | 'other', relative to whoever paid, so
// switching "Who paid" keeps personal items with the person who bought them.
const openCats = new Set();
const cents = v => Math.round(Number(v) * 100);
const ASSIGN = ['shared', 'payer', 'other'];
function itemOwed(total) {
  const items = draft.items || [];
  const sum = items.reduce((a, i) => a + cents(i.price), 0);
  const raw = items.reduce((a, i) => a + (i.assign === 'other' ? cents(i.price) : i.assign === 'shared' ? cents(i.price) / 2 : 0), 0);
  return sum ? Math.round(raw * total / sum) : 0; // scaled to the total so tax splits the same way
}
function itemCats() {
  const cats = new Map();
  (draft.items || []).forEach((it, n) => {
    const c = cats.get(it.category) || { name: it.category, items: [], total: 0 };
    c.items.push({ ...it, n }); c.total += cents(it.price); cats.set(it.category, c);
  });
  return [...cats.values()];
}
function segment(group, value, label) {
  const payer = Number(form.paid_by?.value || me);
  const debtor = S.people.find(p => p.id !== payer);
  const names = { shared: 'Split', payer: who(payer, true), other: who(debtor.id, true) };
  return `<div class="seg" role="radiogroup" aria-label="${esc(label)}">${ASSIGN.map(a =>
    `<label class="seg-${a}"><input type="radio" name="${group}" value="${a}" ${value === a ? 'checked' : ''}><span>${esc(names[a])}</span></label>`).join('')}</div>`;
}
function renderItemSplit() {
  const box = $('#item-split');
  box.hidden = form.split?.value !== 'items';
  if (box.hidden) return;
  if (!draft.cats) draft.cats = itemCats().sort((a, b) => b.total - a.total).map(c => c.name); // stable order while toggling
  const cats = itemCats().sort((a, b) => draft.cats.indexOf(a.name) - draft.cats.indexOf(b.name));
  const payer = Number(form.paid_by.value);
  const debtor = S.people.find(p => p.id !== payer);
  const sums = { shared: 0, payer: 0, other: 0 };
  for (const i of draft.items) sums[i.assign] += cents(i.price);
  const listed = draft.items.filter(i => i.grocery_id);
  const row = (it, sub) => `<div class="cat-row"><div class="cat-name"><strong>${esc(it.name)}</strong>
      <span class="muted small">${sub}</span></div>${segment(`a-i-${it.n}`, it.assign, `${it.name} is for`)}</div>`;
  box.style.cssText = `--c-payer: var(--person-${pnum(payer)}); --c-other: var(--person-${pnum(debtor.id)}); --c-payer-soft: var(--person-${pnum(payer)}-soft); --c-other-soft: var(--person-${pnum(debtor.id)}-soft)`;
  box.innerHTML = `
    <div class="split-overview">${ASSIGN.map(a => `<div class="tot tot-${a}"><span>${a === 'shared' ? 'Split' : esc(who(a === 'payer' ? payer : debtor.id, true))}</span><strong>${money(sums[a])}</strong></div>`).join('')}</div>
    <p class="muted small hint">Shared staples are split; the rest is ${esc(isMe(payer) ? 'yours' : name(payer) + "'s")}. Change a group or open it to change one item.</p>
    <ul class="cats">${cats.map((c, ci) => {
      if (c.items.length === 1) {
        const it = c.items[0];
        return `<li class="cat">${row(it, `${esc(c.name)} · ${money(cents(it.price))}${it.grocery_id ? ' · on the list' : ''}`)}</li>`;
      }
      const vals = new Set(c.items.map(i => i.assign));
      const open = openCats.has(c.name);
      return `<li class="cat${open ? ' open' : ''}">
        <div class="cat-row"><button type="button" class="cat-name cat-toggle" data-cat="${esc(c.name)}" aria-expanded="${open}">
          <strong>${esc(c.name)}<svg class="i chev" aria-hidden="true"><use href="#i-chevron"/></svg></strong>
          <span class="muted small">${c.items.length} items · ${money(c.total)}${vals.size > 1 ? ' · mixed' : ''}</span></button>
          ${segment(`a-c-${ci}`, vals.size === 1 ? [...vals][0] : null, `All ${c.name} are for`)}</div>
        ${open ? `<ul class="cat-items">${c.items.map(it => `<li>${row(it, `${money(cents(it.price))}${it.grocery_id ? ' · on the list' : ''}`)}</li>`).join('')}</ul>` : ''}
      </li>`;
    }).join('')}</ul>
    ${listed.length ? `<p class="muted small hint">${icon('check')}Checks off ${esc(listed.map(i => i.name).slice(0, 3).join(', '))}${listed.length > 3 ? ` and ${listed.length - 3} more` : ''} on the list.</p>` : ''}`;
  box.dataset.cats = JSON.stringify(cats.map(c => c.name));
}
function assignItems(input) {
  const [, kind, key] = input.name.split('-');
  if (kind === 'c') {
    const cat = JSON.parse($('#item-split').dataset.cats)[key];
    for (const it of draft.items) if (it.category === cat) it.assign = input.value;
  } else draft.items[key].assign = input.value;
  renderItemSplit();
  $(`#item-split input[name="${input.name}"][value="${input.value}"]`)?.focus();
  chargeSummary();
}
$('#item-split').addEventListener('click', e => {
  const t = e.target.closest('.cat-toggle'); if (!t) return;
  openCats.has(t.dataset.cat) ? openCats.delete(t.dataset.cat) : openCats.add(t.dataset.cat);
  renderItemSplit();
  $(`#item-split .cat-toggle[data-cat="${CSS.escape(t.dataset.cat)}"]`)?.focus();
});

// Money inputs read as money once you leave them: 70 -> 70.00.
const fmtMoneyInput = el => { if (el.value !== '' && !isNaN(el.value)) el.value = Number(el.value).toFixed(2); };
['#f-amt', '#f-owe'].forEach(s => $(s).addEventListener('blur', e => { fmtMoneyInput(e.target); chargeSummary(); }));
form.addEventListener('input', e => { if (['amount', 'f-owe'].includes(e.target.name || e.target.id)) chargeSummary(); });
form.addEventListener('change', e => {
  if (e.target.name === 'repeat' || e.target.name === 'date') repeatHint();
  if (e.target.name?.startsWith('a-')) return assignItems(e.target);
  if (e.target.name === 'paid_by' || e.target.name === 'split') renderItemSplit();
  if (e.target.name === 'split') {
    $('#owe-custom').hidden = e.target.value !== 'custom';
    if (e.target.value === 'custom') { $('#f-owe').value ||= (Number(form.amount.value || 0) / 2).toFixed(2); $('#f-owe').focus(); }
  }
  chargeSummary();
});
$('#expense-save').onclick = async e => {
  e.preventDefault();
  if (!form.reportValidity()) return;
  const { payer, debtor, total, owed, mode } = chargeTerms();
  if (owed > total) return $('#expense-error').textContent = `${who(debtor.id, true)} can't owe more than the ${money(total)} total. Lower the custom amount.`;
  try {
    await act('POST', '/api/expenses', {
      description: form.description.value, amount: form.amount.value, date: form.date.value, paid_by: payer,
      split: mode === 'even' ? 'even' : 'custom',
      shares: mode === 'even' ? undefined : { [payer]: (total - owed) / 100, [debtor.id]: owed / 100 },
      receipt: draft.receipt, items: draft.items, repeat: form.repeat.value,
    });
    dlg.close();
    showTab('money');
    toast(form.repeat.value === 'once' ? (isMe(payer) ? `Charged ${name(debtor.id)} ${money(owed)}` : `${does(debtor.id, 'owe')} ${who(payer)} ${money(owed)}`) : 'Recurring charge set up');
  } catch (err) { $('#expense-error').textContent = err.message; }
};
$('#new-expense').onclick = () => openExpense();
$('#manual-entry').onclick = () => openExpense();
$('#recurring-list').onclick = async e => {
  const row = e.target.closest('.recurring-row'); if (!row) return;
  const r = S.recurring.find(x => x.id === Number(row.dataset.id));
  if (!await confirmBox(`Stop "${r.description}"?`, 'No new charges will be added. Past ones stay in the history.', 'Stop repeating')) return;
  await act('DELETE', `/api/recurring/${r.id}`);
  toast('Stopped');
};

// ---------- confirm / detail ----------
function confirmBox(title, sub, okLabel) {
  return new Promise(resolve => {
    const d = $('#who-dialog');
    $('#who-title').textContent = title;
    $('#who-sub').textContent = sub;
    $('#who-body').innerHTML = '';
    $('#who-footer').innerHTML = `<button value="no" class="btn" data-variant="outline">Cancel</button><button value="yes" class="btn">${esc(okLabel)}</button>`;
    d.onclose = () => resolve(d.returnValue === 'yes');
    d.returnValue = '';
    d.showModal();
  });
}

$('#settle').onclick = async () => {
  const mine = S.balances[me]; const o = other();
  const n = S.expenses.filter(e => !e.paid_at && charge(e).owed).length;
  const sub = mine === 0 ? `Clears ${n} charge${n === 1 ? '' : 's'} that cancel each other out.`
    : `Do this once ${mine > 0 ? `${o.name} has paid you` : `you've paid ${o.name}`} ${money(Math.abs(mine))}. It clears ${n} charge${n === 1 ? '' : 's'}.`;
  if (!await confirmBox('Mark everything paid?', sub, 'Mark all paid')) return;
  await act('POST', '/api/expenses/settle-all');
  toast('All square');
};

// ---------- settle up by Zelle ----------
// Zelle has no link that opens a payment, so this hands over the two things to copy and
// marks everything paid once you say you've sent it.
$('#balance').addEventListener('click', e => { if (e.target.closest('#zelle-pay')) openZelle(); });
function openZelle() {
  const o = other(), owe = -(S.balances[me] ?? 0);
  const n = S.expenses.filter(e => !e.paid_at && charge(e).owed).length;
  const d = $('#zelle-dialog');
  $('#zelle-title').textContent = `Pay ${o.name} with Zelle`;
  const draw = () => {
    const to = person(o.id).zelle;
    $('#zelle-body').innerHTML = `
      <div class="zelle-amount"><span class="house-label">Amount</span><strong>${money(owe)}</strong>
        <button type="button" class="btn" data-variant="outline" data-size="sm" data-zelle-copy="amount">${icon('copy')}Copy amount</button></div>
      ${to ? `<div class="zelle-to"><div class="grow"><div class="house-label">${esc(o.name)}'s Zelle</div><div class="house-value">${esc(to)}</div></div>
          <button type="button" class="btn copy" data-variant="outline" data-size="icon" data-zelle-copy="to" aria-label="Copy ${esc(o.name)}'s Zelle" title="Copy">${icon('copy')}</button></div>`
        : `<div class="field"><label class="label" for="z-to">${esc(o.name)}'s Zelle email or phone</label>
          <div class="add-row"><input id="z-to" class="input" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Email or phone number">
            <button type="button" class="btn" data-zelle-save>Save</button></div>
          <p class="muted small hint">Saved for next time. Change it any time under Names &amp; Zelle.</p></div>`}
      <ol class="zelle-steps">
        <li>Open your bank's app and go to Zelle.</li>
        <li>Send ${money(owe)} to ${esc(to || o.name)}.</li>
        <li>Come back and tap <strong>I sent it</strong>. That marks ${n} charge${n === 1 ? '' : 's'} paid and lets ${esc(o.name)} know.</li>
      </ol>`;
  };
  $('#zelle-body').onclick = async e => {
    const c = e.target.closest('[data-zelle-copy]');
    if (c) return c.dataset.zelleCopy === 'to' ? copyText(person(o.id).zelle, 'Zelle') : copyText((owe / 100).toFixed(2), 'Amount');
    if (!e.target.closest('[data-zelle-save]')) return;
    const v = $('#z-to').value.trim();
    if (!v) return $('#z-to').focus();
    await act('PUT', '/api/people', { people: [{ id: o.id, zelle: v }] });
    draw();
  };
  draw();
  d.onclose = async () => {
    if (d.returnValue !== 'sent') return;
    await act('POST', '/api/expenses/settle-all', { via: 'zelle' });
    toast(`Sent. You and ${o.name} are all square`);
  };
  d.returnValue = '';
  d.showModal();
}

async function setPaid(x, paid) {
  await act('PATCH', `/api/expenses/${x.id}`, { paid });
  toast(paid ? `${x.description} marked paid` : `${x.description} is unpaid again`, () => act('PATCH', `/api/expenses/${x.id}`, { paid: !paid }));
}

$('#tab-money').addEventListener('click', e => {
  const row = e.target.closest('.expense'); if (!row) return;
  const x = S.expenses.find(x => x.id === Number(row.dataset.id));
  if (e.target.closest('.mark-paid')) return setPaid(x, true);
  const { debtor, owed } = charge(x);
  $('#detail-title').textContent = x.description;
  $('#detail-sub').textContent = `${who(x.paid_by, true)} paid ${money(x.amount_cents)} · ${new Date(x.date + 'T12:00').toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  $('#detail-body').innerHTML = (x.receipt ? `<a href="/receipts/${x.receipt}" target="_blank" aria-label="Open the receipt photo"><img class="receipt-thumb" src="/receipts/${x.receipt}" alt="Receipt photo"></a>` : '')
    + `<div class="charge-summary ${x.paid_at ? 'is-paid' : ''}"><span>${esc(does(debtor.id, 'owe'))} ${esc(who(x.paid_by))}</span>
        <strong>${money(owed)}</strong><span class="state">${x.paid_at ? `Paid ${fmtDay(x.paid_at.slice(0, 10))}` : 'Unpaid'}</span></div>`
    + (x.items?.length ? `<details class="items"><summary>${x.items.length} items</summary><ul>${x.items.map(i =>
      `<li><span>${esc(i.name)}${i.assign ? ` <span class="tag tag-${i.assign}">${i.assign === 'shared' ? 'Split' : esc(who(i.assign === 'payer' ? x.paid_by : debtor.id, true))}</span>` : ''}</span><span>$${Number(i.price).toFixed(2)}</span></li>`).join('')}</ul></details>` : '');
  $('#detail-paid').innerHTML = x.paid_at ? 'Mark unpaid' : `${icon('check')}Mark paid`;
  $('#detail-paid').hidden = !owed;
  const d = $('#detail-dialog');
  d.onclose = async () => {
    if (d.returnValue === 'toggle-paid') return setPaid(x, !x.paid_at);
    if (d.returnValue !== 'delete') return;
    await act('DELETE', `/api/expenses/${x.id}`);
    toast('Charge deleted');
  };
  d.returnValue = '';
  d.showModal();
});

// ---------- receipt scan ----------
// Small images get upscaled (the model misreads digits below ~1200px); big phone photos get capped.
function fitImage(file, min = 1600, max = 2000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const long = Math.max(img.width, img.height);
      const k = long < min ? min / long : Math.min(1, max / long);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // transparent PNGs would turn black
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

// One scan view at a time: the picker (idle), the progress card (reading) or the recovery card (error).
let scanState = 'idle';
function setScanState(state) {
  scanState = state;
  $('#scan-drop').hidden = $('#manual-entry').hidden = state !== 'idle';
  $('#scan-status').hidden = state === 'idle';
  $('#tab-scan').dataset.state = state;
}
$('#scan-status').addEventListener('click', e => {
  if (e.target.closest('#scan-retry')) $('#scan-file').click();
  if (e.target.closest('#scan-manual')) { setScanState('idle'); openExpense(); }
});

$('#scan-file').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  e.target.value = '';
  const status = $('#scan-status');
  let dataUrl;
  try { dataUrl = await fitImage(file); } catch { return scanFailed("That file isn't a photo we can open."); }
  setScanState('reading');
  const t0 = Date.now();
  status.innerHTML = `<img src="${dataUrl}" alt="">
    <div class="status-line"><svg class="i spin"><use href="#i-loader"/></svg><span>Reading the receipt…</span><span id="scan-secs" class="muted" style="margin-left:auto">0s</span></div>
    <div class="progress"><div id="scan-bar"></div></div>
    <div class="muted small">Usually 30–90 seconds. You can switch tabs while it works.</div>`;
  // The model doesn't report progress; ease toward 95% over ~90s so the bar feels honest.
  const tick = setInterval(() => {
    const s = (Date.now() - t0) / 1000;
    $('#scan-secs').textContent = Math.round(s) + 's';
    $('#scan-bar').style.width = (95 * (1 - Math.exp(-s / 40))) + '%';
  }, 1000);
  try {
    const r = await api('POST', '/api/receipts/scan', { image: dataUrl, scanner: me });
    setScanState('idle');
    showTab('scan');
    openExpense({
      description: r.merchant || 'Groceries', amount: Number(r.total).toFixed(2),
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : today(), receipt: r.receipt, items: r.items,
      subtotal: r.subtotal, tax: r.tax, warnings: r.warnings, transcript: r.transcript,
    });
  } catch (err) {
    scanFailed(err.message);
  } finally { clearInterval(tick); }
};
function scanFailed(reason) {
  setScanState('error');
  showTab('scan');
  $('#scan-status').innerHTML = `<div class="warn">${icon('alert')}<div><strong>Couldn't read that receipt</strong>
      <p>${esc(reason)}</p><p>Try a clearer photo: flat, well lit, the whole receipt in frame. Or enter the charge by hand.</p></div></div>
    <div class="scan-actions">
      <button type="button" id="scan-retry" class="btn">${icon('camera')}Try another photo</button>
      <button type="button" id="scan-manual" class="btn" data-variant="outline">${icon('pencil')}Enter by hand</button>
    </div>`;
  $('#scan-retry').focus();
}

// ---------- setup / who am I ----------
function openWho() {
  const d = $('#who-dialog');
  const setup = needsSetup();
  $('#who-title').textContent = setup ? 'Welcome to Roomies' : "Who's using this phone?";
  $('#who-sub').textContent = setup ? 'Shared groceries, charges and a notes board for two.' : 'Switch any time from the top-right.';
  if (setup) {
    $('#who-body').innerHTML = `
      <div class="field"><label class="label" for="n-me">Your name</label><input id="n-me" class="input" value="${esc(S.people[0].name)}" autocomplete="given-name" required></div>
      <div class="field"><label class="label" for="n-them">Your roommate's name</label><input id="n-them" class="input" placeholder="e.g. Hudson" required></div>`;
    $('#who-footer').innerHTML = `<button value="setup" class="btn wide">Get started</button>`;
  } else {
    $('#who-body').innerHTML = `<div class="who-list">${S.people.map(p => `<button value="${p.id}" class="btn" ${p.id === me ? 'aria-current="true"' : `data-variant="outline"`}>
        <span class="avatar-btn" data-person="${pnum(p.id)}" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span>${esc(p.name)}${p.id === me ? '<span class="who-current">This phone</span>' : ''}</button>`).join('')}</div>
      <details class="items rename"><summary>${icon('pencil')}Names &amp; Zelle</summary>
        <div class="rename-body">
          ${S.people.map((p, i) => `<div class="field"><label class="label" for="rn-${p.id}">Person ${i + 1}</label><input id="rn-${p.id}" class="input" data-pid="${p.id}" value="${esc(p.name)}" autocomplete="off"></div>
            <div class="field"><label class="label" for="zl-${p.id}">${esc(p.name)}'s Zelle <span class="muted">(email or phone)</span></label><input id="zl-${p.id}" class="input" data-zelle="${p.id}" value="${esc(p.zelle)}" inputmode="email" autocomplete="off" autocapitalize="off" spellcheck="false"></div>`).join('')}
          <button value="rename" class="btn" data-variant="outline">Save</button></div></details>`;
    $('#who-footer').innerHTML = me ? `<button value="close" class="btn" data-variant="outline">Close</button>` : '';
  }
  d.onclose = async () => {
    const v = d.returnValue;
    if (v === 'setup') {
      const a = $('#n-me').value.trim(), b = $('#n-them').value.trim();
      if (!a || !b) return openWho();
      await act('PUT', '/api/people', { people: [{ id: S.people[0].id, name: a }, { id: S.people[1].id, name: b }] });
      me = S.people[0].id; store.set('me', me); render();
    } else if (v === 'rename') {
      await act('PUT', '/api/people', { people: $$('[data-pid]').map(i => ({ id: Number(i.dataset.pid), name: i.value, zelle: $(`[data-zelle="${i.dataset.pid}"]`).value })) });
      toast('Saved');
    } else if (Number(v)) {
      me = Number(v); store.set('me', me); render();
    } else if (!me) openWho();
  };
  d.returnValue = '';
  d.showModal();
}
$('#who').onclick = openWho;

// ---------- sync ----------
async function poll() {
  try {
    const { version } = await api('GET', '/api/version');
    if (version !== S.version && !document.querySelector('dialog[open]')) { S = await api('GET', '/api/state'); render(); }
  } catch {}
}
(async () => {
  S = await api('GET', '/api/state');
  if (!person(me)) me = null;
  render();
  if (!me || needsSetup()) openWho();
  setInterval(poll, 4000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && poll());
})();
