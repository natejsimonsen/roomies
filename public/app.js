const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);
const today = () => new Date().toLocaleDateString('en-CA');

let S = null;
let me = Number(localStorage.getItem('me')) || null;
const name = id => S.people.find(p => p.id === Number(id))?.name ?? '?';
const other = () => S.people.find(p => p.id !== me);

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error || res.statusText);
  return out;
}
async function act(method, url, body) { S = await api(method, url, body); render(); }

// ---------- rendering ----------
function render() {
  $('#who').textContent = me ? `You: ${name(me)}` : 'Who are you?';
  $('#model-name').textContent = S.model;

  const g = S.groceries;
  $('#grocery-list').innerHTML = g.map(i => `
    <li class="${i.done ? 'done' : ''}" data-id="${i.id}">
      <input type="checkbox" class="check" ${i.done ? 'checked' : ''} aria-label="Got it">
      <div class="grow"><div class="name">${esc(i.name)}</div>
        ${i.added_by && i.added_by !== me ? `<div class="sub">added by ${esc(name(i.added_by))}</div>` : ''}</div>
      <button class="x" aria-label="Remove">×</button>
    </li>`).join('');
  $('#clear-done').hidden = !g.some(i => i.done);
  const open = g.filter(i => !i.done).length;
  document.querySelector('[data-tab=groceries]').lastChild.textContent = open ? `List (${open})` : 'List';

  const o = other();
  const mine = S.balances[me] ?? 0;
  $('#balance-card').innerHTML = !me ? '<span class="muted">Pick who you are to see balances.</span>'
    : mine === 0 ? `<div class="big">All square</div><div class="muted">with ${esc(o.name)}</div>`
    : mine > 0 ? `<div class="muted">${esc(o.name)} owes you</div><div class="big owed">${money(mine)}</div>`
    : `<div class="muted">You owe ${esc(o.name)}</div><div class="big owe">${money(-mine)}</div>`;
  $('#settle').disabled = !me || mine === 0;

  $('#expense-list').innerHTML = S.expenses.map(e => {
    const myShare = e.shares[me] ?? 0;
    const effect = e.paid_by === me ? e.amount_cents - myShare : -myShare;
    const sub = e.kind === 'settle'
      ? `${esc(name(e.paid_by))} paid ${esc(name(Object.keys(e.shares)[0]))}`
      : `${esc(name(e.paid_by))} paid · ${e.date}${e.receipt ? ' · 🧾' : ''}`;
    return `<li class="${e.kind}" data-id="${e.id}">
      <div class="grow"><div class="name">${esc(e.description)}</div><div class="sub">${sub}</div></div>
      <div class="amt">${money(e.amount_cents)}<div class="sub">${effect === 0 ? '' : effect > 0 ? `+${money(effect)}` : money(effect)}</div></div>
    </li>`;
  }).join('');
}

// ---------- tabs ----------
document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  document.querySelectorAll('nav button, .tab').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  $(`#tab-${b.dataset.tab}`).classList.add('active');
  localStorage.setItem('tab', b.dataset.tab);
});
document.querySelector(`nav [data-tab=${localStorage.getItem('tab') || 'groceries'}]`)?.click();

// ---------- groceries ----------
$('#grocery-form').onsubmit = async e => {
  e.preventDefault();
  const v = $('#grocery-input').value.trim();
  if (!v) return;
  $('#grocery-input').value = '';
  await act('POST', '/api/groceries', { name: v, added_by: me });
};
$('#grocery-list').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  if (e.target.matches('.x')) return act('DELETE', `/api/groceries/${li.dataset.id}`);
  if (e.target.matches('.check')) return act('PATCH', `/api/groceries/${li.dataset.id}`, { done: e.target.checked });
};
$('#clear-done').onclick = () => act('POST', '/api/groceries/clear-done');

// ---------- expense dialog ----------
const dlg = $('#expense-dialog'), form = $('#expense-form');
let draft = {};

function openExpense(prefill = {}) {
  draft = prefill;
  form.reset();
  $('#expense-error').textContent = '';
  $('#expense-title').textContent = prefill.title || 'New expense';
  form.description.value = prefill.description || '';
  form.amount.value = prefill.amount ?? '';
  form.date.value = prefill.date || today();
  form.paid_by.innerHTML = S.people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  form.paid_by.value = me || S.people[0].id;
  $('#split-options').innerHTML = [['even', 'Split 50/50'], ...S.people.map(p => [p.id, `All ${p.name}`]), ['custom', 'Custom']]
    .map(([v, l], i) => `<label><input type="radio" name="split" value="${v}" ${i === 0 ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('');
  $('#custom-shares').innerHTML = `<div class="row">${S.people.map(p =>
    `<label>${esc(p.name)}<input type="number" step="0.01" min="0" inputmode="decimal" data-share="${p.id}"></label>`).join('')}</div>`;
  $('#custom-shares').hidden = true;
  const img = $('#expense-receipt');
  img.hidden = !prefill.receipt; if (prefill.receipt) img.src = `/receipts/${prefill.receipt}`;
  const items = prefill.items || [];
  $('#expense-items').hidden = !items.length;
  $('#expense-items summary').textContent = `${items.length} items read from receipt`;
  $('#expense-items .items').innerHTML = items.map(i => `<li><span>${esc(i.name)}</span><span>$${Number(i.price).toFixed(2)}</span></li>`).join('')
    + (prefill.subtotal != null ? `<li class="sum"><span>Subtotal</span><span>$${prefill.subtotal.toFixed(2)}</span></li>
      <li class="sum"><span>Tax</span><span>$${prefill.tax.toFixed(2)}</span></li>` : '')
    + (prefill.transcript ? `<li class="raw"><details><summary>What the model read</summary><pre>${esc(prefill.transcript)}</pre></details></li>` : '');
  $('#expense-warnings').innerHTML = (prefill.warnings || []).map(w => `<p>⚠️ ${esc(w)}</p>`).join('');
  if (prefill.warnings?.length) $('#expense-items').open = true;
  dlg.showModal();
}
form.addEventListener('change', e => {
  if (e.target.name === 'split') $('#custom-shares').hidden = e.target.value !== 'custom';
  if (e.target.name === 'amount' || e.target.name === 'split') {
    const half = (Number(form.amount.value) / 2).toFixed(2);
    document.querySelectorAll('[data-share]').forEach(i => { if (!i.value) i.value = half; });
  }
});
$('#expense-save').onclick = async e => {
  e.preventDefault();
  if (!form.reportValidity()) return;
  const split = form.split.value;
  const shares = {};
  document.querySelectorAll('[data-share]').forEach(i => shares[i.dataset.share] = Number(i.value || 0));
  try {
    await act('POST', '/api/expenses', {
      description: form.description.value, amount: form.amount.value, date: form.date.value,
      paid_by: form.paid_by.value, split, shares: split === 'custom' ? shares : undefined,
      receipt: draft.receipt, items: draft.items,
    });
    dlg.close();
    document.querySelector('nav [data-tab=money]').click();
  } catch (err) { $('#expense-error').textContent = err.message; }
};
$('#new-expense').onclick = () => openExpense();

$('#settle').onclick = async () => {
  const mine = S.balances[me]; const o = other();
  const [from, to] = mine < 0 ? [me, o.id] : [o.id, me];
  const amt = (Math.abs(mine) / 100).toFixed(2);
  if (!confirm(`Record that ${name(from)} paid ${name(to)} $${amt}?`)) return;
  await act('POST', '/api/expenses', { description: 'Settled up', amount: amt, paid_by: from, split: String(to), kind: 'settle' });
};

$('#expense-list').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  const x = S.expenses.find(x => x.id === Number(li.dataset.id));
  const lines = [`${x.description} — ${money(x.amount_cents)}`, `${name(x.paid_by)} paid on ${x.date}`,
    ...Object.entries(x.shares).map(([id, c]) => `  ${name(id)}'s share: ${money(c)}`)];
  if (x.receipt) window.open(`/receipts/${x.receipt}`, '_blank');
  if (confirm(lines.join('\n') + '\n\nDelete this?')) await act('DELETE', `/api/expenses/${x.id}`);
};

// ---------- receipt scan ----------
// Small images get upscaled: the model misreads digits below ~1200px. Big phone photos get capped.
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
  const tick = setInterval(() => $('#scan-secs').textContent = Math.round((Date.now() - t0) / 1000) + 's', 1000);
  status.innerHTML = `<img src="${dataUrl}" alt=""><div><span class="spinner"></span>Reading receipt on the Mac… <span id="scan-secs" class="muted">0s</span></div>
    <div class="muted">Usually under a minute; the first scan also loads the model.</div>`;
  try {
    const r = await api('POST', '/api/receipts/scan', { image: dataUrl });
    status.innerHTML = `<img src="${dataUrl}" alt=""><div><strong>${esc(r.merchant || 'Receipt')}</strong> · $${Number(r.total).toFixed(2)} · ${r.items.length} items
      <span class="muted">(${r.seconds.toFixed(0)}s)</span></div>`;
    openExpense({
      title: 'Check the receipt', description: r.merchant || 'Groceries', amount: Number(r.total).toFixed(2),
      date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : today(), receipt: r.receipt, items: r.items,
      subtotal: r.subtotal, tax: r.tax, warnings: r.warnings, transcript: r.transcript,
    });
  } catch (err) {
    status.innerHTML = `<p class="error">Couldn't read that receipt: ${esc(err.message)}</p>`;
  } finally { clearInterval(tick); }
};

// ---------- who am I ----------
function openWho() {
  $('#who-options').innerHTML = S.people.map(p => `<button value="${p.id}" class="${p.id === me ? 'primary' : ''}">${esc(p.name)}</button>`).join('');
  $('#rename').innerHTML = S.people.map(p => `<input data-pid="${p.id}" value="${esc(p.name)}">`).join('');
  $('#who-dialog').showModal();
}
$('#who').onclick = openWho;
$('#who-dialog').onclose = async () => {
  const v = $('#who-dialog').returnValue;
  if (v === 'rename') {
    await act('PUT', '/api/people', { people: [...document.querySelectorAll('[data-pid]')].map(i => ({ id: Number(i.dataset.pid), name: i.value })) });
    return openWho();
  }
  if (Number(v)) { me = Number(v); localStorage.setItem('me', me); render(); }
};

// ---------- sync ----------
async function poll() {
  try {
    const { version } = await api('GET', '/api/version');
    if (version !== S.version && !dlg.open) { S = await api('GET', '/api/state'); render(); }
  } catch {}
}
(async () => {
  S = await api('GET', '/api/state');
  render();
  if (!me) openWho();
  setInterval(poll, 4000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && poll());
})();
