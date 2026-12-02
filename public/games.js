// Games mode: card games, who won them, and who's ahead. Hidden until someone taps
// five times quickly anywhere. Shares app.js's globals ($, S, me, who, act, ...).

// ---------- the secret: five quick taps ----------
// Counts taps outside dialogs and form controls, so ticking off groceries fast never opens it.
let taps = [];
document.addEventListener('pointerdown', e => {
  if (e.button > 0 || document.body.classList.contains('mode-screen')) return;
  if (e.target.closest('dialog, input, textarea, select, label')) { taps = []; return; }
  const now = e.timeStamp;
  taps = [...taps.filter(t => now - t < 1500), now];
  if (taps.length < 5) return;
  taps = [];
  showTab('games');
  toast('Games mode ♠');
});

// ---------- dates and ranges ----------
const dayStr = d => d.toLocaleDateString('en-CA');
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return dayStr(d); };
const RANGES = { today: ['Today', 0], week: ['Week', 6], month: ['Month', 29], year: ['Year', 364] };
const RANGE_WORDS = { today: 'today', week: 'this week', month: 'this month', year: 'this year' };
let range = store.get('games-range') in RANGES ? store.get('games-range') : 'today';

const game = id => S.games.find(g => g.id === Number(id));
const inRange = () => S.plays.filter(p => p.date >= daysAgo(RANGES[range][1]));
// Fixed order (person 1, person 2) everywhere in the overview, so color and side never swap.
const pair = () => S.people.slice(0, 2);
const tally = plays => {
  const w = Object.fromEntries(S.people.map(p => [p.id, 0]));
  let ties = 0;
  for (const p of plays) p.winner == null ? ties++ : w[p.winner]++;
  return { w, ties };
};
const totals = rounds => Object.fromEntries(S.people.map(p => [p.id, (rounds || []).reduce((a, r) => a + (Number(r[p.id]) || 0), 0)]));

// ---------- overview ----------
function renderGames() {
  $('#games-range').innerHTML = Object.entries(RANGES).map(([k, [l]]) =>
    `<label><input type="radio" name="games-range" value="${k}" ${k === range ? 'checked' : ''}><span>${l}</span></label>`).join('');
  const [a, b] = pair();
  const plays = inRange();
  const { w, ties } = tally(plays);
  const lead = w[a.id] - w[b.id];
  const leader = lead > 0 ? a : lead < 0 ? b : null;
  const when = RANGE_WORDS[range];

  const headline = !plays.length ? `No games ${when}`
    : !leader ? `All square ${when}`
    : range === 'today' ? `${who(leader.id, true)} ${isMe(leader.id) ? 'are' : 'is'} winning today`
    : `${who(leader.id, true)} ${isMe(leader.id) ? 'lead' : 'leads'} ${when}`;
  const side = p => `<div class="side" data-person="${pnum(p.id)}"><span class="who"><span class="dot"></span>${esc(who(p.id, true))}</span>
    <strong>${w[p.id]}</strong></div>`;
  const streak = currentStreak();
  $('#games-hero').dataset.person = leader ? pnum(leader.id) : '';
  $('#games-hero').innerHTML = `
    <div class="label-sm">${esc(headline)}</div>
    <div class="faceoff">${side(a)}<span class="vs">vs</span>${side(b)}</div>
    <div class="tug" role="img" aria-label="${esc(`${a.name} ${w[a.id]} wins, ${b.name} ${w[b.id]} wins, ${ties} ties`)}">
      ${plays.length ? `<span data-person="${pnum(a.id)}" style="flex:${w[a.id]}"></span>${ties ? `<span class="tie" style="flex:${ties}"></span>` : ''}<span data-person="${pnum(b.id)}" style="flex:${w[b.id]}"></span>` : '<span class="tie" style="flex:1"></span>'}
    </div>
    <div class="stats">
      <div><span>Played</span><strong>${plays.length}</strong></div>
      <div><span>Ties</span><strong>${ties}</strong></div>
      <div><span>Streak</span><strong>${streak ? `${streak.n}<small> · ${esc(who(streak.id, true))}</small>` : '–'}</strong></div>
    </div>`;


  $('#games-by-game').hidden = !S.games.length;
  $('#games-list').innerHTML = S.games.map(g => {
    const gp = plays.filter(p => p.game_id === g.id);
    const t = tally(gp);
    const n = gp.length;
    return `<div class="row game-row" data-id="${g.id}">
      <span class="ico">${icon('spade')}</span>
      <div class="grow"><div class="name">${esc(g.name)}</div>
        <div class="sub">${n ? `${n} played ${when}` : `Not played ${when}`}${g.low_wins && g.scoring === 'points' ? ' · low score wins' : ''}</div></div>
      <div class="record" aria-label="${esc(`${a.name} ${t.w[a.id]}, ${b.name} ${t.w[b.id]}`)}">
        <span class="nums"><b data-person="${pnum(a.id)}">${t.w[a.id]}</b>–<b data-person="${pnum(b.id)}">${t.w[b.id]}</b></span>
        <span class="mini">${n ? `<i data-person="${pnum(a.id)}" style="flex:${t.w[a.id]}"></i><i class="tie" style="flex:${t.ties}"></i><i data-person="${pnum(b.id)}" style="flex:${t.w[b.id]}"></i>` : ''}</span>
      </div>
      <button class="btn edit-game" data-variant="ghost" data-size="icon-sm" aria-label="Edit ${esc(g.name)}">${icon('pencil')}</button>
    </div>`;
  }).join('');

  const recent = plays.slice(0, 30);
  $('#games-recent').hidden = !recent.length;
  $('#games-recent-count').textContent = plays.length > 30 ? `latest 30 of ${plays.length}` : plays.length;
  $('#plays-list').innerHTML = recent.map(p => {
    const g = game(p.game_id);
    const t = p.rounds && totals(p.rounds);
    const score = t ? pair().map(x => t[x.id]).join('–') : '';
    return `<div class="row play-row" data-id="${p.id}" ${p.winner ? `data-person="${pnum(p.winner)}"` : ''}>
      <span class="ico">${icon(p.winner ? 'trophy' : 'swap')}</span>
      <div class="grow"><div class="name">${esc(g?.name ?? 'Game')}</div>
        <div class="sub">${p.winner ? `${esc(does(p.winner, 'win'))}` : 'Tie'} · ${p.date === today() ? 'today' : fmtDay(p.date)}${p.rounds?.length > 1 ? ` · ${p.rounds.length} rounds` : ''}</div></div>
      ${score ? `<div class="amt">${score}</div>` : ''}
    </div>`;
  }).join('');

  $('#games-empty').hidden = S.games.length > 0;
  $('#games-cal-group').hidden = !S.games.length;
  renderCalendar();
  $('#score-game').disabled = !S.games.length;
}

// Who won the most recent games in a row (over everything loaded, not just the range).
function currentStreak() {
  const decided = S.plays.filter(p => p.winner != null);
  if (!decided.length) return null;
  const id = decided[0].winner;
  let n = 0;
  for (const p of decided) { if (p.winner !== id) break; n++; }
  return n > 1 ? { id, n } : null;
}

$('#games-range').onchange = e => { range = e.target.value; store.set('games-range', range); renderGames(); };

// ---------- calendar: who won each day, GitHub-contributions style ----------
// One square per day for the last year. Color = who won the day (most wins),
// shade = how many games were played. Tap or hover a day for the blurb underneath.
let calDay = null;
function dayResult(date) {
  const plays = S.plays.filter(p => p.date === date);
  const { w, ties } = tally(plays);
  const [a, b] = pair();
  const winner = w[a.id] > w[b.id] ? a : w[b.id] > w[a.id] ? b : null;
  return { plays, w, ties, winner, a, b };
}
function dayLine(date, r) {
  if (!r.plays.length) return 'No games';
  const score = `${r.w[r.a.id]}–${r.w[r.b.id]}${r.ties ? `, ${r.ties} tie${r.ties > 1 ? 's' : ''}` : ''}`;
  if (!r.winner) return `Even day, ${score}`;
  const lead = r.winner === r.a ? score : `${r.w[r.b.id]}–${r.w[r.a.id]}${r.ties ? `, ${r.ties} tie${r.ties > 1 ? 's' : ''}` : ''}`;
  return `${does(r.winner.id, 'win')} the day ${lead}`;
}
function renderCalendar() {
  if (!S.games.length) return;
  const end = new Date(today() + 'T12:00');
  const start = new Date(end); start.setDate(start.getDate() - 364 - start.getDay()); // a Sunday, 52-53 weeks back
  const cells = [], months = [];
  let col = 0;
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const date = dayStr(d);
    if (d.getDay() === 0 && d > start) col++;
    if (d.getDate() === 1 || (d.getTime() === start.getTime())) months.push([col, d.toLocaleDateString(undefined, { month: 'short' })]);
    const r = dayResult(date);
    const n = r.plays.length;
    const level = !n ? 0 : n === 1 ? 1 : n <= 3 ? 2 : 3;
    cells.push(`<button type="button" class="cell${r.plays.length && !r.winner ? ' tie' : ''}" data-date="${date}" data-level="${level}"
      ${r.winner ? `data-person="${pnum(r.winner.id)}"` : ''} style="grid-row:${d.getDay() + 1};grid-column:${col + 2}"
      ${date === calDay ? 'aria-pressed="true"' : ''} aria-label="${esc(`${fmtDay(date)}: ${dayLine(date, r)}`)}"></button>`);
  }
  // Drop a month label that would sit on top of the one before it.
  const labels = months.filter(([c], i) => i === 0 ? months.length < 2 || months[1][0] - c >= 3 : true);
  $('#games-cal').innerHTML = `<div class="cal-grid" style="--cols:${col + 1}">
    ${labels.map(([c, m]) => `<span class="cal-month" style="grid-column:${c + 2}">${esc(m)}</span>`).join('')}
    ${['Mon', 'Wed', 'Fri'].map((l, i) => `<span class="cal-wd" style="grid-row:${i * 2 + 2}">${l}</span>`).join('')}
    ${cells.join('')}</div>`;
  const sc = $('#games-cal');
  sc.scrollLeft = sc.scrollWidth; // today is on the right, like GitHub
  if (!calDay) calDay = S.plays[0]?.date || today();
  calBlurb(calDay);
  const [a, b] = pair();
  $('#games-cal-legend').innerHTML = `<span data-person="${pnum(a.id)}"><i></i>${esc(who(a.id, true))}</span>
    <span data-person="${pnum(b.id)}"><i></i>${esc(who(b.id, true))}</span><span><i class="tie"></i>Even</span>
    <span class="cal-shade">Fewer<i data-level="1"></i><i data-level="2"></i><i data-level="3"></i>More games</span>`;
}
function calBlurb(date) {
  calDay = date;
  $$('#games-cal .cell[aria-pressed]').forEach(c => c.removeAttribute('aria-pressed'));
  $(`#games-cal .cell[data-date="${date}"]`)?.setAttribute('aria-pressed', 'true');
  const r = dayResult(date);
  const games = [...Map.groupBy(r.plays, p => p.game_id)].map(([gid, ps]) => {
    const t = tally(ps);
    return `${esc(game(gid)?.name ?? 'Game')} <span class="muted">${ps.length > 1 ? `${t.w[r.a.id]}–${t.w[r.b.id]}` : ps[0].winner ? esc(who(ps[0].winner, true)) : 'tie'}</span>`;
  });
  const d = new Date(date + 'T12:00');
  $('#games-cal-blurb').dataset.person = r.winner ? pnum(r.winner.id) : '';
  $('#games-cal-blurb').innerHTML = `<div class="when">${esc(date === today() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }))}</div>
    <div class="what">${r.winner ? '<span class="dot"></span>' : ''}${esc(dayLine(date, r))}</div>
    ${games.length ? `<div class="games muted small">${games.join(' · ')}</div>` : ''}`;
}
$('#games-cal').addEventListener('click', e => { const c = e.target.closest('.cell'); if (c) calBlurb(c.dataset.date); });
$('#games-cal').addEventListener('pointerover', e => { const c = e.target.closest('.cell'); if (c && e.pointerType === 'mouse') calBlurb(c.dataset.date); });

// ---------- adding and editing games ----------
function openGame(g) {
  const f = $('#game-form'), d = $('#game-dialog');
  $('#game-title').textContent = g ? 'Edit game' : 'Add a game';
  f.name.value = g?.name || '';
  $('#g-scoring').innerHTML = pills('scoring', [['points', 'Keep points'], ['win', 'Just who won']], g?.scoring || 'points');
  f.low_wins.checked = !!g?.low_wins;
  $('#g-low-field').hidden = (g?.scoring || 'points') !== 'points';
  $('#game-delete').hidden = !g;
  $('#game-save').textContent = g ? 'Save' : 'Add game';
  $('#game-error').textContent = '';
  d.returnValue = '';
  d.showModal();
  if (!g) f.name.focus();
  d.onclose = async () => {
    if (d.returnValue !== 'delete') return;
    const n = S.plays.filter(p => p.game_id === g.id).length;
    if (n && !await confirmBox(`Delete ${g.name}?`, `Its ${n} recorded game${n === 1 ? '' : 's'} go too.`, 'Delete')) return;
    await act('DELETE', `/api/games/${g.id}`);
    toast(`${g.name} deleted`);
  };
  $('#game-save').onclick = async ev => {
    ev.preventDefault();
    const body = { name: f.name.value, scoring: f.scoring.value, low_wins: f.low_wins.checked };
    try {
      await act(g ? 'PATCH' : 'POST', g ? `/api/games/${g.id}` : '/api/games', body);
      d.close('save');
      toast(g ? 'Game updated' : `${body.name.trim()} added`);
    } catch (err) { $('#game-error').textContent = err.message; }
  };
}
$('#g-scoring').onchange = e => { $('#g-low-field').hidden = e.target.value !== 'points'; };
$('#add-game').onclick = () => openGame();

// ---------- scoring ----------
// A points game in progress survives closing the sheet (or the phone locking) until it's saved.
const loadDraft = () => { try { return JSON.parse(store.get('game-draft')) || null; } catch { return null; } };
const saveDraft = d => store.set('game-draft', JSON.stringify(d));
const clearDraft = () => { try { localStorage.removeItem('game-draft'); } catch {} };
let play = null; // { game_id, rounds: [{pid: value}] }

function openPlay(gameId) {
  const draft = loadDraft();
  const id = Number(gameId) || draft?.game_id || Number(store.get('last-game')) || S.games[0].id;
  play = draft && draft.game_id === id ? draft : { game_id: id, rounds: [{}] };
  if (!game(play.game_id)) play = { game_id: S.games[0].id, rounds: [{}] };
  $('#p-date').value = today();
  $('#play-error').textContent = '';
  renderPlay(true);
  const d = $('#play-dialog');
  d.returnValue = '';
  d.showModal();
  d.querySelector('.round input')?.focus();
}

function renderPlay(opening = false) {
  const g = game(play.game_id);
  $('#play-games').innerHTML = pills('play_game', S.games.map(x => [x.id, x.name]), g.id);
  const resumed = opening && g.scoring === 'points' && play.rounds.some(r => Object.values(r).some(v => v !== '' && v != null));
  $('#play-sub').innerHTML = resumed ? `Picking up where you left off. <button type="button" id="play-reset" class="link">Start over</button>` : '';
  const ps = peopleMeFirst();
  if (g.scoring === 'win') {
    $('#play-body').innerHTML = `<div class="winner-pick">${ps.map(p => `<button type="button" class="winner" data-winner="${p.id}" data-person="${pnum(p.id)}">
        <span class="avatar-btn" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span><strong>${esc(does(p.id, 'win'))}</strong></button>`).join('')}</div>
      <button type="button" class="btn tie-btn" data-variant="ghost" data-winner="">It's a tie</button>`;
    $('#play-save').hidden = true;
    return;
  }
  $('#play-save').hidden = false;
  $('#play-body').innerHTML = `
    <div class="scoreboard" aria-live="polite"></div>
    <div class="rounds">
      <div class="round head"><span></span>${ps.map(p => `<span data-person="${pnum(p.id)}">${esc(who(p.id, true))}</span>`).join('')}<span></span></div>
      ${play.rounds.map((r, i) => `<div class="round" data-i="${i}"><span class="rn">${i + 1}</span>
        ${ps.map(p => `<input type="number" class="input" data-pid="${p.id}" value="${esc(r[p.id] ?? '')}" placeholder="0" enterkeyhint="next"
          aria-label="Round ${i + 1}, ${esc(who(p.id, true))}">`).join('')}
        ${play.rounds.length > 1 ? `<button type="button" class="btn x" data-variant="ghost" data-size="icon-sm" aria-label="Remove round ${i + 1}">${icon('x')}</button>` : '<span></span>'}</div>`).join('')}
    </div>
    <button type="button" id="add-round" class="btn" data-variant="outline">${icon('plus')}Add round</button>`;
  renderScoreboard();
}

function renderScoreboard() {
  const g = game(play.game_id), t = totals(play.rounds), ps = peopleMeFirst();
  const vals = ps.map(p => t[p.id]);
  const best = (g.low_wins ? Math.min : Math.max)(...vals);
  const any = play.rounds.some(r => Object.values(r).some(v => Number(v)));
  const top = ps.filter(p => t[p.id] === best);
  $('#play-dialog .scoreboard').innerHTML = ps.map(p => `<div class="score" data-person="${pnum(p.id)}" ${any && top.length === 1 && top[0] === p ? 'data-leading' : ''}>
    <span class="who"><span class="dot"></span>${esc(who(p.id, true))}</span><strong>${t[p.id]}</strong></div>`).join('');
  $('#play-save').textContent = !any ? 'Save' : top.length > 1 ? 'Save tie' : `Save · ${does(top[0].id, 'win')}`;
}

$('#play-games').onchange = e => {
  saveDraftIfStarted();
  const id = Number(e.target.value);
  const d = loadDraft();
  play = d && d.game_id === id ? d : { game_id: id, rounds: [{}] };
  renderPlay(play === d);
};
function saveDraftIfStarted() {
  if (play && play.rounds.some(r => Object.values(r).some(v => v !== ''))) saveDraft(play);
}
$('#play-body').addEventListener('input', e => {
  const inp = e.target.closest('.round input'); if (!inp) return;
  play.rounds[inp.closest('.round').dataset.i][inp.dataset.pid] = inp.value;
  saveDraft(play);
  renderScoreboard();
});
$('#play-body').addEventListener('keydown', e => {
  // Enter walks across the round, then opens the next one.
  if (e.key !== 'Enter' || !e.target.matches('.round input')) return;
  e.preventDefault();
  const all = $$('#play-body .round input');
  const next = all[all.indexOf(e.target) + 1];
  if (next) next.focus(); else addRound();
});
function addRound() {
  play.rounds.push({});
  saveDraft(play);
  renderPlay();
  $$('#play-body .round input').at(-2)?.focus();
}
$('#play-body').addEventListener('click', async e => {
  if (e.target.closest('#add-round')) return addRound();
  const x = e.target.closest('.round .x');
  if (x) {
    play.rounds.splice(Number(x.closest('.round').dataset.i), 1);
    saveDraft(play);
    return renderPlay();
  }
  const w = e.target.closest('[data-winner]');
  if (w) return savePlay({ winner: w.dataset.winner === '' ? null : Number(w.dataset.winner) });
});
$('#play-sub').addEventListener('click', e => {
  if (!e.target.closest('#play-reset')) return;
  play.rounds = [{}];
  clearDraft();
  renderPlay();
  $('#play-body .round input')?.focus();
});
$('#play-save').onclick = e => { e.preventDefault(); savePlay({ rounds: play.rounds }); };

async function savePlay(body) {
  const g = game(play.game_id);
  const before = new Set(S.plays.map(p => p.id));
  try {
    await act('POST', '/api/plays', { game_id: g.id, date: $('#p-date').value || today(), ...body });
  } catch (err) { return $('#play-error').textContent = err.message; }
  clearDraft();
  store.set('last-game', g.id);
  $('#play-dialog').close('save');
  const saved = S.plays.find(p => !before.has(p.id));
  const msg = saved?.winner ? `${does(saved.winner, 'win')} ${g.name}` : `${g.name}: a tie`;
  toast(msg, saved && (() => act('DELETE', `/api/plays/${saved.id}`)));
}

$('#score-game').onclick = () => openPlay();
$('#games-list').addEventListener('click', e => {
  const row = e.target.closest('.game-row'); if (!row) return;
  if (e.target.closest('.edit-game')) return openGame(game(row.dataset.id));
  openPlay(row.dataset.id);
});
$('#plays-list').addEventListener('click', async e => {
  const row = e.target.closest('.play-row'); if (!row) return;
  const p = S.plays.find(x => x.id === Number(row.dataset.id));
  const g = game(p.game_id);
  const t = p.rounds && totals(p.rounds);
  const sub = `${p.winner ? does(p.winner, 'win') : 'Tie'} · ${fmtDay(p.date)}${t ? ` · ${peopleMeFirst().map(x => `${who(x.id, true)} ${t[x.id]}`).join(', ')}` : ''}`;
  if (!await confirmBox(`Delete this ${g?.name ?? 'game'}?`, sub, 'Delete')) return;
  await act('DELETE', `/api/plays/${p.id}`);
  toast('Game deleted', () => act('POST', '/api/restore', { table: 'plays', id: p.id }));
});
