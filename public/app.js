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

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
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
const TITLES = { list: 'List', money: 'Money', scan: 'Scan', notes: 'Notes' };

function render() {
  $('#who .avatar-btn').textContent = me ? name(me)[0].toUpperCase() : '?';
  $('#who-name').textContent = me ? name(me) : 'You';
  renderGroceries();
  renderMoney();
  renderNotes();
}

function renderGroceries() {
  const o = other();
  const forMe = store.get('for') ?? 'me';
  $('#for-picker').innerHTML = [['me', `For me`], ['both', 'For both'], ['them', `For ${o.name}`]]
    .map(([v, l]) => `<label><input type="radio" name="for" value="${v}" ${v === forMe ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('');

  const open = S.groceries.filter(g => !g.done);
  const done = S.groceries.filter(g => g.done);
  const groups = [
    [`${name(me)} wants`, open.filter(g => g.for_person === me)],
    ['Shared', open.filter(g => g.for_person == null)],
    [`${o.name} wants`, open.filter(g => g.for_person === o.id)],
  ];
  const row = g => `
    <div class="row ${g.done ? 'done' : ''} ${g.id === lastAdded ? 'enter' : ''}" data-id="${g.id}">
      <input type="checkbox" class="input" ${g.done ? 'checked' : ''} aria-label="Got ${esc(g.name)}">
      <div class="grow"><div class="name">${esc(g.name)}</div>
        ${g.added_by && g.added_by !== me && g.for_person !== g.added_by ? `<div class="sub">added by ${esc(name(g.added_by))}</div>` : ''}</div>
      <button class="btn x" data-variant="ghost" data-size="icon-sm" aria-label="Remove ${esc(g.name)}">${icon('x')}</button>
    </div>`;
  $('#grocery-groups').innerHTML = groups.filter(([, items]) => items.length).map(([title, items]) => `
    <div class="group">
      <div class="group-head"><h2>${esc(title)}</h2><span class="count">${items.length}</span></div>
      <div class="list">${items.map(row).join('')}</div>
    </div>`).join('') + (done.length ? `
    <div class="group">
      <div class="done-head group-head"><h2>Got it</h2>
        <button id="clear-done" class="btn" data-variant="ghost" data-size="sm">Clear</button></div>
      <div class="list">${done.map(row).join('')}</div>
    </div>` : '');
  $('#grocery-empty').hidden = S.groceries.length > 0;
  lastAdded = null;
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
  const who = e.paid_by === me ? `You charged ${esc(debtor.name)}` : `${esc(name(e.paid_by))} charged you`;
  const sub = paid ? `${who} · paid ${fmtDay(e.paid_at.slice(0, 10))}` : `${who} · ${fmtDay(e.date)}`;
  return `<div class="row expense ${paid ? 'paid' : ''}" data-id="${e.id}">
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
    : `<div class="label-sm">${mine > 0 ? `${esc(o.name)} owes you` : `You owe ${esc(o.name)}`}</div>
       <div class="big ${mine > 0 ? 'owed' : 'owe'}">${money(Math.abs(mine))}</div>
       <div class="label-sm">${unpaid.length} unpaid charge${unpaid.length === 1 ? '' : 's'}</div>`;
  $('#new-expense-label').textContent = `Charge ${o.name}`;
  $('#settle').disabled = !unpaid.length;

  $('#recurring').hidden = !S.recurring.length;
  const monthly = S.recurring.reduce((a, r) => a + (r.frequency === 'monthly' ? r.amount_cents : Math.round(r.amount_cents * 52 / 12)), 0);
  $('#recurring-total').textContent = S.recurring.length ? `≈ ${money(monthly)}/mo` : '';
  $('#recurring-list').innerHTML = S.recurring.map(r => `<div class="row recurring-row" data-id="${r.id}">
      <span class="ico">${icon('repeat')}</span>
      <div class="grow"><div class="name">${esc(r.description)}</div>
        <div class="sub">${r.frequency === 'monthly' ? `Monthly, ${ord(r.day)}` : `Weekly, ${new Date(r.next_date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' })}`} · ${r.paid_by === me ? 'you pay' : esc(name(r.paid_by)) + ' pays'}</div></div>
      <div class="amt">${money(r.amount_cents)}<div class="sub">next ${fmtDay(r.next_date)}</div></div>
    </div>`).join('');

  $('#unpaid-group').hidden = !unpaid.length;
  $('#unpaid-count').textContent = unpaid.length;
  $('#unpaid-list').innerHTML = unpaid.map(chargeRow).join('');
  $('#paid-group').hidden = !paid.length;
  $('#paid-list').innerHTML = paid.map(chargeRow).join('');
  $('#expense-empty').hidden = S.expenses.length > 0 || S.recurring.length > 0;
}

function renderNotes() {
  const n = S.notes;
  if (document.activeElement !== $('#notes') && $('#notes').value !== n.body) $('#notes').value = n.body;
  $('#notes-meta').textContent = n.updated_at ? `Edited by ${n.updated_by === me ? 'you' : name(n.updated_by)} · ${ago(n.updated_at)}` : 'Shared with both of you.';
}

// ---------- tabs ----------
function showTab(tab) {
  $$('.tabbar [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === `tab-${tab}`));
  $('#title').textContent = TITLES[tab];
  store.set('tab', tab);
  scrollTo(0, 0);
}
$$('.tabbar [data-tab]').forEach(b => b.onclick = () => {
  showTab(b.dataset.tab);
  // The camera button goes straight to the photo picker unless a scan is already running.
  if (b.dataset.tab === 'scan' && $('#scan-status').hidden) $('#scan-file').click();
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
    toast(`Removed ${g.name}`, () => act('POST', '/api/groceries', { name: g.name, added_by: g.added_by, for_person: g.for_person }));
  } else if (e.target.matches('input[type=checkbox]')) {
    await act('PATCH', `/api/groceries/${g.id}`, { done: e.target.checked });
  }
};

// ---------- expense editor ----------
const dlg = $('#expense-dialog'), form = $('#expense-form');
let draft = {};

const pills = (groupName, options, checked) => options.map(([v, l]) =>
  `<label><input type="radio" name="${groupName}" value="${v}" ${String(v) === String(checked) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('');

function openExpense(prefill = {}) {
  draft = prefill;
  form.reset();
  $('#expense-error').textContent = '';
  $('#expense-title').textContent = prefill.receipt ? 'Check the receipt' : 'New expense';
  $('#expense-sub').textContent = prefill.receipt ? 'Read from your photo. Fix anything that looks off.' : '';
  form.description.value = prefill.description || '';
  form.amount.value = prefill.amount ?? '';
  form.date.value = prefill.date || today();
  $('#paid-picker').innerHTML = pills('paid_by', S.people.map(p => [p.id, p.id === me ? 'You' : p.name]), me || S.people[0].id);
  $('#split-picker').innerHTML = pills('split', [['even', 'Half'], ['all', 'All of it'], ['custom', 'Custom amount']], 'even');
  $('#f-owe').hidden = true; $('#f-owe').value = '';
  $('#repeat-field').hidden = !!prefill.receipt;
  $('#repeat-picker').innerHTML = pills('repeat', [['once', 'Just once'], ['weekly', 'Every week'], ['monthly', 'Every month']], 'once');
  $('#repeat-hint').textContent = '';
  chargeSummary();

  $('#expense-warnings').innerHTML = (prefill.receipt ? `<img class="receipt-thumb" src="/receipts/${prefill.receipt}" alt="Receipt">` : '')
    + (prefill.warnings || []).map(w => `<div class="warn">${icon('alert')}<span>${esc(w)}</span></div>`).join('');
  const items = prefill.items || [];
  $('#expense-items').hidden = !items.length;
  $('#expense-items').open = !!prefill.warnings?.length;
  $('#expense-items summary').textContent = `${items.length} items read from the receipt`;
  $('#expense-items ul').innerHTML = items.map(i => `<li><span>${esc(i.name)}</span><span>$${Number(i.price).toFixed(2)}</span></li>`).join('')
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
  const owed = mode === 'all' ? total : mode === 'custom' ? Math.round(Number($('#f-owe').value || 0) * 100) : Math.floor(total / 2);
  return { payer, debtor, total, owed, mode };
}
function chargeSummary() {
  const { payer, debtor, total, owed } = chargeTerms();
  $('#owe-label').textContent = debtor.id === me ? 'You owe' : `${debtor.name} owes`;
  $('#f-owe').placeholder = `How much ${debtor.id === me ? 'you owe' : debtor.name + ' owes'}`;
  $('#charge-summary').innerHTML = !total ? '' : `<span>${payer === me ? `You're charging ${esc(debtor.name)}` : `${esc(name(payer))} is charging you`}</span>
    <strong>${money(Math.min(owed, total))}</strong>`;
}
form.addEventListener('input', e => { if (['amount', 'f-owe'].includes(e.target.name || e.target.id)) chargeSummary(); });
form.addEventListener('change', e => {
  if (e.target.name === 'repeat' || e.target.name === 'date') repeatHint();
  if (e.target.name === 'split') {
    $('#f-owe').hidden = e.target.value !== 'custom';
    if (e.target.value === 'custom') { $('#f-owe').value ||= (Number(form.amount.value || 0) / 2).toFixed(2); $('#f-owe').focus(); }
  }
  chargeSummary();
});
$('#expense-save').onclick = async e => {
  e.preventDefault();
  if (!form.reportValidity()) return;
  const { payer, debtor, total, owed, mode } = chargeTerms();
  if (owed > total) return $('#expense-error').textContent = `${debtor.id === me ? 'You' : debtor.name} can't owe more than the total.`;
  try {
    await act('POST', '/api/expenses', {
      description: form.description.value, amount: form.amount.value, date: form.date.value, paid_by: payer,
      split: mode === 'even' ? 'even' : 'custom',
      shares: mode === 'even' ? undefined : { [payer]: (total - owed) / 100, [debtor.id]: owed / 100 },
      receipt: draft.receipt, items: draft.items, repeat: form.repeat.value,
    });
    dlg.close();
    showTab('money');
    toast(form.repeat.value === 'once' ? `Charged ${money(owed)}` : 'Recurring charge set up');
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
  $('#detail-sub').textContent = `${name(x.paid_by)} paid ${money(x.amount_cents)} · ${new Date(x.date + 'T12:00').toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  $('#detail-body').innerHTML = (x.receipt ? `<a href="/receipts/${x.receipt}" target="_blank"><img class="receipt-thumb" src="/receipts/${x.receipt}" alt="Receipt"></a>` : '')
    + `<div class="charge-summary ${x.paid_at ? 'is-paid' : ''}"><span>${debtor.id === me ? 'You owe' : `${esc(debtor.name)} owes`} ${x.paid_by === me ? 'you' : esc(name(x.paid_by))}</span>
        <strong>${money(owed)}</strong><span class="state">${x.paid_at ? `Paid ${fmtDay(x.paid_at.slice(0, 10))}` : 'Unpaid'}</span></div>`
    + (x.items?.length ? `<details class="items"><summary>${x.items.length} items</summary><ul>${x.items.map(i =>
      `<li><span>${esc(i.name)}</span><span>$${Number(i.price).toFixed(2)}</span></li>`).join('')}</ul></details>` : '');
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

$('#scan-file').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  e.target.value = '';
  const status = $('#scan-status');
  const dataUrl = await fitImage(file);
  status.hidden = false;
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
    const r = await api('POST', '/api/receipts/scan', { image: dataUrl });
    status.hidden = true;
    showTab('scan');
    openExpense({
      description: r.merchant || 'Groceries', amount: Number(r.total).toFixed(2),
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : today(), receipt: r.receipt, items: r.items,
      subtotal: r.subtotal, tax: r.tax, warnings: r.warnings, transcript: r.transcript,
    });
  } catch (err) {
    status.innerHTML = `<div class="warn">${icon('alert')}<span>Couldn't read that receipt: ${esc(err.message)}</span></div>`;
  } finally { clearInterval(tick); }
};

// ---------- notes ----------
let noteTimer;
$('#notes').oninput = () => {
  $('#notes-meta').textContent = 'Saving…';
  clearTimeout(noteTimer);
  noteTimer = setTimeout(async () => {
    const { version } = await api('PUT', '/api/notes', { body: $('#notes').value, updated_by: me });
    S.version = version;
    S.notes = { body: $('#notes').value, updated_by: me, updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
    $('#notes-meta').textContent = 'Saved';
  }, 600);
};

// ---------- setup / who am I ----------
function openWho() {
  const d = $('#who-dialog');
  const setup = needsSetup();
  $('#who-title').textContent = setup ? 'Welcome to Roomies' : "Who's using this phone?";
  $('#who-sub').textContent = setup ? 'Shared groceries, expenses and notes for two.' : 'Switch any time from the tab bar.';
  if (setup) {
    $('#who-body').innerHTML = `
      <div class="field"><label class="label" for="n-me">Your name</label><input id="n-me" class="input" value="${esc(S.people[0].name)}" autocomplete="given-name" required></div>
      <div class="field"><label class="label" for="n-them">Your roommate's name</label><input id="n-them" class="input" placeholder="e.g. Hudson" required></div>`;
    $('#who-footer').innerHTML = `<button value="setup" class="btn" style="width:100%">Get started</button>`;
  } else {
    $('#who-body').innerHTML = `<div class="who-list">${S.people.map(p => `<button value="${p.id}" class="btn" ${p.id === me ? "" : `data-variant="outline"`}>
        <span class="avatar-btn">${esc(p.name[0].toUpperCase())}</span>${esc(p.name)}</button>`).join('')}</div>
      <details class="items"><summary>Change names</summary>
        <div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">
          ${S.people.map(p => `<input class="input" data-pid="${p.id}" value="${esc(p.name)}" aria-label="Name">`).join('')}
          <button value="rename" class="btn" data-variant="outline">Save names</button></div></details>`;
    $('#who-footer').innerHTML = '';
  }
  d.onclose = async () => {
    const v = d.returnValue;
    if (v === 'setup') {
      const a = $('#n-me').value.trim(), b = $('#n-them').value.trim();
      if (!a || !b) return openWho();
      await act('PUT', '/api/people', { people: [{ id: S.people[0].id, name: a }, { id: S.people[1].id, name: b }] });
      me = S.people[0].id; store.set('me', me); render();
    } else if (v === 'rename') {
      await act('PUT', '/api/people', { people: $$('[data-pid]').map(i => ({ id: Number(i.dataset.pid), name: i.value })) });
      toast('Names updated');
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
