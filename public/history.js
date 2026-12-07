// History: the full log of changes from /api/history, newest first, with deletes
// that can be undone and the weekly backup's status. Shares app.js's globals.

const SECTIONS = { '': 'All', money: 'Money', list: 'List', meals: 'Meals', chores: 'Chores', notes: 'Notes', games: 'Games', home: 'Home' };
const SECTION_ICON = { money: 'wallet', list: 'cart', meals: 'utensils', chores: 'broom', notes: 'note', games: 'spade', home: 'home' };
let historySection = store.get('history-section') in SECTIONS ? store.get('history-section') : '';
let historyEvents = [];
let historyLoading = 0;

$('#open-history').onclick = () => showTab('history');

async function loadHistory(reset) {
  const ticket = ++historyLoading; // a newer load (filter change, poll) wins
  const before = reset ? '' : historyEvents.at(-1)?.id ?? '';
  const q = new URLSearchParams({ section: historySection, before });
  let out;
  try { out = await api('GET', `/api/history?${q}`); } catch (err) { return toast(`Couldn't load history: ${err.message}`); }
  if (ticket !== historyLoading) return;
  historyEvents = reset ? out.events : [...historyEvents, ...out.events];
  renderHistory(out);
}

// Server times are UTC ("2026-12-02 17:07:00").
const utc = at => new Date(at.replace(' ', 'T') + 'Z');
function dayHeading(d) {
  const key = dayStr(d);
  if (key === today()) return 'Today';
  if (key === daysAgo(1)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}
const cap = s => s[0].toUpperCase() + s.slice(1);

function renderHistory(out) {
  $('#history-filter').innerHTML = Object.entries(SECTIONS).map(([k, l]) =>
    `<label><input type="radio" name="history-section" value="${k}" ${k === historySection ? 'checked' : ''}><span>${l}</span></label>`).join('');

  const days = Map.groupBy(historyEvents, e => dayStr(utc(e.at)));
  $('#history-list').innerHTML = !historyEvents.length
    ? `<div class="empty-state"><svg class="i lg"><use href="#i-history"/></svg><h2>Nothing here yet</h2><p>Changes show up here as you both use the app.</p></div>`
    : [...days].map(([, evs]) => `<div class="group">
        <div class="group-head"><h2>${esc(dayHeading(utc(evs[0].at)))}</h2></div>
        <div class="list">${evs.map(e => {
          const subject = e.person && person(e.person) ? who(e.person, true) : '';
          const text = subject ? `<b>${esc(subject)}</b> ${esc(e.summary)}` : esc(cap(e.summary));
          return `<div class="row event" data-action="${e.action}" data-id="${e.id}" ${e.person ? `data-person="${pnum(e.person)}"` : ''}>
            <span class="ico">${icon(e.action === 'delete' ? 'trash' : SECTION_ICON[e.section] || 'history')}</span>
            <div class="grow"><div class="name">${text}</div>
              <div class="sub">${historySection ? '' : `${SECTIONS[e.section] ?? e.section} · `}${utc(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}${e.person ? '' : ' · automatic'}</div></div>
            ${e.restorable ? `<button class="btn restore" data-variant="outline" data-size="sm">Restore</button>` : ''}
          </div>`;
        }).join('')}</div></div>`).join('');
  $('#history-more').hidden = !out.more;

  const b = out.backup;
  $('#backup-card').innerHTML = `
    <div class="backup-line"><strong>Weekly backup</strong>
      <span class="muted small">${b.last ? `Last saved ${esc(fmtDay(b.last))}` : 'Not saved yet'} to <code>${esc(b.dir.replace(/^\/Users\/[^/]+/, '~'))}</code></span></div>
    <a class="btn" data-variant="outline" data-size="sm" href="/api/backup" download="roomies-backup-${today()}.json">${icon('download')}Download everything</a>`;
}

$('#history-filter').onchange = e => { historySection = e.target.value; store.set('history-section', historySection); loadHistory(true); };
$('#history-more').onclick = () => loadHistory(false);
$('#history-list').addEventListener('click', async e => {
  const b = e.target.closest('.restore'); if (!b) return;
  const ev = historyEvents.find(x => x.id === Number(b.closest('.event').dataset.id));
  b.disabled = true;
  try {
    await act('POST', '/api/restore', { table: ev.ref_table, id: ev.ref_id });
    toast('Restored');
  } catch (err) { b.disabled = false; toast(err.message); }
});
