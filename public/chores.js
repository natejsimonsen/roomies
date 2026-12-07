// Chores: things that come round again. Shared ones both of you see; a personal one only its owner
// sees (the server never sends the other person's). Tick one off and it moves to its next day; due ones
// ping by ntfy and sit on your calendars. Shares app.js's globals, dayStr/daysAgo from games.js and
// dayPlus/plural from meals.js.

// Starting points: name, how it repeats, every N.
const CHORE_IDEAS = [
  ['Water the plants', 'days', 5], ['Wash the sheets', 'weekly', 1], ['Clean the bathroom', 'weekly', 1],
  ['Take out the trash', 'weekly', 1], ['Vacuum', 'weekly', 1], ['Wipe down the kitchen', 'days', 3],
  ['Wash the towels', 'weekly', 1], ['Mop the floors', 'weekly', 2], ['Clean out the fridge', 'weekly', 2],
  ['Change the air filter', 'monthly', 3], ['Descale the coffee maker', 'monthly', 1],
];
// An icon from the name; the broom for anything else.
const CHORE_ICON = [
  ['sprout', /plant|water(ing)? |garden|flower|herb/], ['bed', /sheet|\bbed|linen|pillow/],
  ['bath', /bath|toilet|restroom|shower|\bsink|\btub/], ['trash', /trash|garbage|recycl|\bbins?\b|compost/],
  ['shirt', /laundry|towel|cloth|iron|fold/], ['paw', /\bcat\b|\bdog|litter|\bpet|fish|feed/],
  ['utensils', /dish|kitchen|fridge|oven|stove|microwave|coffee|counter/],
];
const choreIcon = c => CHORE_ICON.find(([, re]) => re.test(c.name.toLowerCase()))?.[0] || 'broom';
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const daysTo = d => Math.round((new Date(d + 'T12:00') - new Date(today() + 'T12:00')) / 864e5);
const longDay = d => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const choreDays = c => c.weekdays ? c.weekdays.split(',').map(Number) : [new Date((c.anchor || c.due_date) + 'T12:00').getDay()];

// Same wording as the server's (History and calendar descriptions).
function scheduleText(c) {
  const n = c.every, s = n === 1 ? '' : 's';
  if (c.repeat === 'once') return 'Once';
  if (c.repeat === 'days') return n === 1 ? 'Every day' : n % 7 === 0 ? `Every ${n / 7 === 1 ? '' : n / 7 + ' '}week${n / 7 === 1 ? '' : 's'} after it's done` : `Every ${n} days`;
  if (c.repeat === 'weekly') return `Every ${n === 1 ? '' : n + ' '}week${s} on ${choreDays(c).sort().map(d => WD[d]).join(', ')}`;
  return `Every ${n === 1 ? '' : n + ' '}month${s} on the ${ord(Number(c.anchor.slice(8, 10)))}`;
}
// [state, label] for the due pill.
function choreWhen(c) {
  if (!c.due_date) return ['done', 'Done'];
  const n = daysTo(c.due_date);
  if (n < 0) return ['overdue', n === -1 ? '1 day late' : `${-n} days late`];
  if (n === 0) return ['today', 'Today'];
  if (n === 1) return ['soon', 'Tomorrow'];
  if (n < 7) return ['soon', WD[new Date(c.due_date + 'T12:00').getDay()]];
  return ['later', fmtDay(c.due_date)];
}
// Whose job: "Just you", "Either of you", "Your turn", "Hudson's".
const poss = id => isMe(id) ? 'Your' : `${name(id)}'s`;
const choreWho = c => c.owner ? 'Just you' : !c.assignee ? 'Either of you' : c.rotate ? `${poss(c.assignee)} turn` : isMe(c.assignee) ? 'Yours' : `${name(c.assignee)}'s`;
// Yours to do: your personal ones, shared ones on you, and shared ones on either of you.
const isMyChore = c => !!c.owner || !c.assignee || isMe(c.assignee);
const choreLog = c => S.chore_log.filter(l => l.chore_id === c.id);
const sinceDays = d => { const n = -daysTo(d); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };
function lastDone(c) {
  const l = choreLog(c).find(l => !l.skipped);
  return l ? `done ${sinceDays(l.date)}${c.owner ? '' : ` by ${who(l.person)}`}` : '';
}
const choreColor = c => c.owner || c.assignee ? ` data-person="${pnum(c.owner || c.assignee)}"` : '';

let choreFilter = ['all', 'mine', 'shared'].includes(store.get('chore-filter')) ? store.get('chore-filter') : 'all';
let choreJustDone = null;

function renderChores() {
  // A dot on the tab when something of yours is due.
  $('[data-tab=chores]').toggleAttribute('data-due', S.chores.some(c => c.due_date && c.due_date <= today() && isMyChore(c)));
  $('#chores-filter').innerHTML = [['all', 'All'], ['mine', 'Yours'], ['shared', 'Shared']].map(([v, l]) =>
    `<label><input type="radio" name="chore-filter" value="${v}" ${v === choreFilter ? 'checked' : ''}><span>${l}</span></label>`).join('');
  $('#chores-filter').hidden = !S.chores.length;

  // A one-off that's done stays a week, so you can see it went.
  const recent = daysAgo(7);
  const shown = S.chores.filter(c => (choreFilter === 'all' || (choreFilter === 'mine' ? isMyChore(c) : !c.owner))
    && (c.due_date || choreLog(c)[0]?.date >= recent));
  const end = dayPlus(6);
  const groups = [
    ['Overdue', shown.filter(c => c.due_date && c.due_date < today())],
    ['Today', shown.filter(c => c.due_date === today())],
    ['This week', shown.filter(c => c.due_date > today() && c.due_date <= end)],
    ['Later', shown.filter(c => c.due_date > end)],
    ['Done', shown.filter(c => !c.due_date)],
  ];
  const row = c => {
    const [st, label] = choreWhen(c);
    const sub = [choreWho(c), scheduleText(c), lastDone(c)].filter(Boolean).join(' · ');
    return `<div class="row chore-row${c.id === choreJustDone ? ' enter' : ''}" data-id="${c.id}" data-state="${st}"${choreColor(c)}>
      <span class="ico">${icon(choreIcon(c))}</span>
      <button type="button" class="grow chore-open" aria-label="${esc(c.name)}, ${esc(label)}. Details">
        <span class="name">${esc(c.name)}${c.owner ? `<svg class="i lock" aria-label="private"><use href="#i-lock"/></svg>` : ''}</span>
        <span class="sub">${esc(sub)}</span></button>
      <span class="chore-due" data-state="${st}">${esc(label)}</span>
      ${c.due_date ? `<button type="button" class="btn chore-check" data-variant="outline" data-size="icon" aria-label="Mark ${esc(c.name)} done" title="Done">${icon('check')}</button>` : ''}
    </div>`;
  };
  $('#chores-groups').innerHTML = groups.filter(([, cs]) => cs.length).map(([title, cs]) => `
    <div class="group chore-group" data-group="${title.toLowerCase().replace(' ', '-')}">
      <div class="group-head"><h2>${title}</h2><span class="count">${cs.length}</span></div>
      <div class="list">${cs.map(row).join('')}</div>
    </div>`).join('');
  choreJustDone = null;

  const none = !S.chores.length;
  $('#chores-empty').hidden = shown.length > 0;
  $('#chores-empty-title').textContent = none ? 'No chores yet' : choreFilter === 'mine' ? 'Nothing on you' : 'No shared chores';
  $('#chores-empty-text').textContent = none ? 'Add the things that come round again. Tap one to start:' : 'Switch to All to see the rest.';
  $('#chore-ideas').hidden = !none;
  $('#chore-ideas').innerHTML = none ? CHORE_IDEAS.slice(0, 6).map(([n], i) => `<button type="button" class="btn" data-variant="outline" data-size="sm" data-idea="${i}">${icon(choreIcon({ name: n }))}${esc(n)}</button>`).join('') : '';
  renderFair();
}

// Who's been doing the shared chores lately, as a split bar.
function renderFair() {
  const since = daysAgo(30), shared = new Set(S.chores.filter(c => !c.owner).map(c => c.id));
  const done = S.chore_log.filter(l => !l.skipped && l.date >= since && shared.has(l.chore_id));
  const box = $('#chores-fair');
  box.hidden = !done.length || choreFilter === 'mine';
  if (box.hidden) return;
  const ps = peopleMeFirst().map(p => ({ ...p, n: done.filter(l => l.person === p.id).length }));
  box.innerHTML = `<div class="fair-head"><span>Shared chores, last 30 days</span><span class="muted">${plural(done.length, 'time')}</span></div>
    <div class="fair-bar" role="img" aria-label="${ps.map(p => `${who(p.id, true)} ${p.n}`).join(', ')}">${ps.filter(p => p.n).map(p =>
      `<span data-person="${pnum(p.id)}" style="flex:${p.n}"></span>`).join('')}</div>
    <div class="fair-legend">${ps.map(p => `<span data-person="${pnum(p.id)}"><i></i>${esc(who(p.id, true))} <b>${p.n}</b></span>`).join('')}</div>`;
}

// Done or skipped, with an undo. Says what happens next.
async function doChore(c, { skip = false, date } = {}) {
  try {
    await act('POST', `/api/chores/${c.id}/done`, { skip, date });
  } catch (err) { return toast(err.message); }
  const logged = S.logged, now = S.chores.find(x => x.id === c.id);
  choreJustDone = c.id;
  renderChores();
  const next = now?.due_date ? `Next ${daysTo(now.due_date) < 7 ? WD[new Date(now.due_date + 'T12:00').getDay()] : fmtDay(now.due_date)}` : '';
  const turn = now?.rotate && now.assignee ? `, ${isMe(now.assignee) ? 'your' : `${name(now.assignee)}'s`} turn` : '';
  toast(`${skip ? 'Skipped' : 'Done'}${next ? `. ${next}${turn}` : ''}`, () => act('DELETE', `/api/chore-log/${logged}`));
}

$('#chores-filter').onchange = e => { choreFilter = e.target.value; store.set('chore-filter', choreFilter); renderChores(); };
$('#chores-groups').addEventListener('click', e => {
  const r = e.target.closest('.chore-row'); if (!r) return;
  const c = S.chores.find(x => x.id === Number(r.dataset.id));
  if (e.target.closest('.chore-check')) return doChore(c);
  openChoreDetail(c);
});
$('#chore-ideas').addEventListener('click', e => {
  const b = e.target.closest('[data-idea]'); if (!b) return;
  const [n, repeat, every] = CHORE_IDEAS[b.dataset.idea];
  openChore(null, { name: n, repeat, every });
});
$('#chore-new').onclick = () => openChore();

// ---------- one chore ----------
function openChoreDetail(c) {
  const d = $('#chore-detail');
  const [st, label] = choreWhen(c);
  const log = choreLog(c);
  if (c.owner || c.assignee) d.querySelector('.gd-head').dataset.person = pnum(c.owner || c.assignee);
  else delete d.querySelector('.gd-head').dataset.person;
  $('#cd-icon').innerHTML = icon(choreIcon(c));
  $('#cd-title').textContent = c.name;
  $('#cd-sub').textContent = `${scheduleText(c)}${c.owner ? ' · only you see it' : ''}`;
  const counts = c.owner ? [] : peopleMeFirst().map(p => [p, log.filter(l => !l.skipped && l.person === p.id).length]);
  $('#cd-body').innerHTML = `
    <div class="chore-status" data-state="${st}">
      <span class="house-label">${c.due_date ? 'Due' : 'Finished'}</span>
      <strong>${c.due_date ? (st === 'overdue' ? `${label} · ${fmtDay(c.due_date)}` : st === 'later' || st === 'soon' ? longDay(c.due_date) : label) : esc(sinceDays(log[0]?.date ?? today()))}</strong>
      <span class="muted small">${esc(choreWho(c))}${c.rotate && c.assignee ? `, then ${esc(who(S.people.find(p => p.id !== c.assignee).id))}` : ''}</span>
    </div>
    ${c.due_date ? `<label class="chore-when"><span>Done on</span><input id="cd-date" type="date" class="input" value="${today()}" max="${today()}"></label>` : ''}
    ${c.notes ? `<p class="chore-notes">${esc(c.notes)}</p>` : ''}
    ${log.length ? `<div class="chore-history">
      <div class="group-head"><h2>Lately</h2>${counts.length ? `<span class="count">${counts.map(([p, n]) => `${esc(who(p.id, true))} ${n}`).join(' · ')}</span>` : ''}</div>
      <ul>${log.slice(0, 8).map((l, i) => `<li${l.person ? ` data-person="${pnum(l.person)}"` : ''}>
        <i aria-hidden="true"></i><span>${l.skipped ? 'Skipped' : 'Done'}${c.owner || !l.person ? '' : ` by ${esc(who(l.person))}`}</span>
        <span class="muted">${esc(longDay(l.date))}</span>
        ${i === 0 ? `<button type="button" class="btn" data-variant="ghost" data-size="sm" data-undo="${l.id}">Undo</button>` : ''}</li>`).join('')}</ul>
    </div>` : ''}`;
  $('#cd-done').hidden = !c.due_date;
  $('#cd-skip').hidden = !c.due_date || c.repeat === 'once';
  $('#cd-body').onclick = async e => {
    const u = e.target.closest('[data-undo]'); if (!u) return;
    d.close();
    await act('DELETE', `/api/chore-log/${u.dataset.undo}`);
    toast('Undone');
  };
  d.onclose = () => {
    const v = d.returnValue, date = $('#cd-date')?.value;
    if (v === 'done') doChore(c, { date: date && date !== today() ? date : undefined });
    else if (v === 'skip') doChore(c, { skip: true });
    else if (v === 'edit') openChore(c);
  };
  d.returnValue = '';
  d.showModal();
}

// ---------- add / edit ----------
const cf = $('#chore-form');
const checkedDays = () => $$('#c-days input:checked').map(i => Number(i.value));
function choreFormSync() {
  const o = other(), priv = cf.whose.value === 'private', rep = cf.repeat.value, n = Number(cf.every.value) || 1;
  $('#c-whose-hint').textContent = priv ? `Only you see it: here, in History and on your calendar. ${name(o.id)} won't.` : 'Both of you see it.';
  $('#c-who-field').hidden = priv;
  $('#c-every-field').hidden = rep === 'once';
  $('#c-every-unit').textContent = { days: n === 1 ? 'day' : 'days', weekly: n === 1 ? 'week' : 'weeks', monthly: n === 1 ? 'month' : 'months' }[rep] || '';
  $('#c-days-field').hidden = rep !== 'weekly';
  $('#c-due-label').textContent = rep === 'once' ? 'Day' : 'Next due';
  const due = cf.due.value;
  if (rep === 'weekly' && !checkedDays().length && due) $(`#c-days input[value="${new Date(due + 'T12:00').getDay()}"]`).checked = true;
  $('#c-schedule-hint').textContent = !due ? '' : rep === 'days' ? `Counted from when it's done: tick it off and it's due again ${n === 1 ? 'the next day' : `${n} days later`}.`
    : rep === 'weekly' ? `${scheduleText({ repeat: rep, every: n, weekdays: checkedDays().join(','), anchor: due })}, from ${longDay(due)}.`
    : rep === 'monthly' ? `${scheduleText({ repeat: rep, every: n, anchor: due })}, from ${longDay(due)}.` : '';
  const turns = cf.who.value === 'turns', to = priv ? 'on your phone' : turns ? "to whoever's turn it is"
    : cf.who.value ? `to ${who(Number(cf.who.value))}` : 'to both of you';
  $('#c-remind-sub').textContent = `9 AM, ${to}.`;
}
function openChore(c, preset = {}) {
  const d = $('#chore-dialog'), o = other();
  cf.reset();
  $('#chore-title').textContent = c ? 'Edit chore' : 'New chore';
  cf.name.value = c?.name ?? preset.name ?? '';
  $('#chore-idea-list').innerHTML = CHORE_IDEAS.map(([n]) => `<option value="${esc(n)}">`).join('');
  $('#c-whose').innerHTML = pills('whose', [['shared', 'Shared'], ['private', 'Just me']], c?.owner ? 'private' : 'shared');
  $('#c-who').innerHTML = pills('who', [['', 'Either of you'], [me, who(me, true)], [o.id, who(o.id, true)], ['turns', 'Take turns']],
    c?.rotate ? 'turns' : c?.assignee ?? '');
  const repeat = c?.repeat ?? preset.repeat ?? 'days';
  $('#c-repeat').innerHTML = pills('repeat', [['days', 'Every few days'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['once', 'Once']], repeat);
  cf.every.value = c?.every ?? preset.every ?? (repeat === 'days' ? 7 : 1);
  const due = c?.due_date ?? today();
  cf.due.value = due;
  const days = c?.repeat === 'weekly' ? choreDays(c) : [];
  $('#c-days').innerHTML = WD.map((w, i) => `<label><input type="checkbox" value="${i}" ${days.includes(i) ? 'checked' : ''}><span aria-label="${w}">${w[0]}</span></label>`).join('');
  cf.remind_due.checked = c ? !!c.remind_due : true;
  cf.remind_overdue.checked = c ? !!c.remind_overdue : false;
  cf.notes.value = c?.notes ?? '';
  $('#chore-delete').hidden = !c;
  $('#chore-save').textContent = c ? 'Save' : 'Add chore';
  $('#chore-error').textContent = '';
  choreFormSync();
  d.returnValue = '';
  d.showModal();
  if (!c && !preset.name) cf.name.focus();

  d.onclose = async () => {
    if (d.returnValue !== 'delete') return;
    await act('DELETE', `/api/chores/${c.id}`);
    toast(`Deleted ${c.name}`, () => act('POST', '/api/restore', { table: 'chores', id: c.id }));
  };
  $('#chore-save').onclick = async ev => {
    ev.preventDefault();
    if (!cf.reportValidity()) return;
    const turns = cf.who.value === 'turns';
    const body = {
      name: cf.name.value, private: cf.whose.value === 'private', notes: cf.notes.value,
      // Taking turns keeps whoever's up now; a new rotation starts with you.
      assignee: turns ? (c?.rotate ? c.assignee : me) : cf.who.value ? Number(cf.who.value) : null, rotate: turns,
      repeat: cf.repeat.value, every: Number(cf.every.value) || 1, weekdays: checkedDays(), due: cf.due.value,
      remind_due: cf.remind_due.checked, remind_overdue: cf.remind_overdue.checked,
    };
    try {
      await act(c ? 'PATCH' : 'POST', c ? `/api/chores/${c.id}` : '/api/chores', body);
      d.close('save');
      if (!c) choreJustDone = S.added;
      showTab('chores');
      renderChores();
      toast(c ? 'Saved' : `Added ${body.name.trim()}`);
    } catch (err) { $('#chore-error').textContent = err.message; }
  };
}
cf.addEventListener('change', choreFormSync);
cf.addEventListener('input', e => {
  if (e.target.name === 'every') choreFormSync();
  // Picking one of the ideas on a new chore sets a sensible schedule.
  if (e.target.name !== 'name' || !$('#chore-delete').hidden) return;
  const idea = CHORE_IDEAS.find(([n]) => n.toLowerCase() === e.target.value.trim().toLowerCase());
  if (!idea) return;
  cf.querySelector(`input[name=repeat][value=${idea[1]}]`).checked = true;
  cf.every.value = idea[2];
  choreFormSync();
});

// ---------- calendar sync ----------
async function openCal() {
  if (!me) return openWho();
  const d = $('#cal-dialog');
  $('#cal-body').innerHTML = '<p class="muted small">Loading…</p>';
  d.showModal();
  try { drawCal(await api('GET', '/api/calendar')); }
  catch (err) { $('#cal-body').innerHTML = `<p class="muted small">${esc(err.message)}</p>`; }
}
function drawCal(cal) {
  const base = cal.base || location.origin, o = other();
  const feed = (title, sub, p) => {
    const url = base + p, webcal = url.replace(/^https?:/, 'webcal:');
    return `<div class="cal-feed">
      <div><strong>${title}</strong><p class="muted small">${sub}</p></div>
      <div class="cal-feed-actions">
        <a class="btn" data-variant="outline" data-size="sm" href="${esc(webcal)}">${icon('calendar')}Apple Calendar</a>
        <a class="btn" data-variant="outline" data-size="sm" href="https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}" target="_blank" rel="noopener">${icon('calendar')}Google Calendar</a>
        <button type="button" class="btn" data-variant="ghost" data-size="sm" data-cal-copy="${esc(url)}">${icon('link')}Copy link</button>
      </div></div>`;
  };
  $('#cal-body').innerHTML = `
    <label class="check-line"><input type="checkbox" id="cal-on" class="input" ${cal.on ? 'checked' : ''}><span><strong>Sync chores to your calendars</strong>
      <span class="muted small">${cal.on ? 'On for both of you. Turn it off and the chores clear out of every subscribed calendar.' : 'Off. Turn it on, then subscribe once on each phone or computer.'}</span></span></label>
    ${cal.on ? `
      ${feed('House calendar', `Shared chores, for both of you. ${esc(o.name)} subscribes to the same one.`, cal.house)}
      <label class="check-line"><input type="checkbox" id="cal-meals" class="input" ${cal.meals ? 'checked' : ''}><span><strong>Add planned dinners</strong>
        <span class="muted small">Meals from the List tab, on the house calendar.</span></span></label>
      ${feed('Your private chores', `Only yours, on your calendar. ${esc(o.name)} has their own link on their phone.`, cal.mine)}
      <p class="muted small hint">Calendars check for changes on their own: Apple about every hour (Settings › Calendar › Accounts › Subscribed to change it), Google every few hours.</p>
      ${cal.base ? '' : `<div class="warn">${icon('alert')}<span>Google Calendar loads calendars from Google's servers, which can't reach Roomies on the tailnet. Apple Calendar on your own devices works now. For Google, the Mac has to share just these calendar links publicly (see the README).</span></div>`}
      <button type="button" id="cal-reset" class="btn danger-ghost" data-variant="ghost" data-size="sm">Make new links</button>` : ''}`;
  $('#cal-body').onchange = async e => {
    const key = { 'cal-on': 'on', 'cal-meals': 'meals' }[e.target.id]; if (!key) return;
    try { drawCal(await api('PUT', '/api/calendar', { [key]: e.target.checked })); }
    catch (err) { toast(err.message); }
  };
  $('#cal-body').onclick = async e => {
    const c = e.target.closest('[data-cal-copy]');
    if (c) return copyText(c.dataset.calCopy, 'Calendar link');
    if (!e.target.closest('#cal-reset')) return;
    $('#cal-dialog').close();
    if (!await confirmBox('Make new calendar links?', 'The old links stop updating. You and your roommate subscribe again with the new house link.', 'Make new links')) return;
    try { await api('POST', '/api/calendar/reset'); toast('New links made'); openCal(); }
    catch (err) { toast(err.message); }
  };
}
$('#open-cal').onclick = openCal;
