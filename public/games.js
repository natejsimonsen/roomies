// Games mode: card games, who won them, and who's ahead. Hidden until someone taps
// five times quickly anywhere. Shares app.js's globals ($, S, me, who, act, ...) and
// game-library.js's GAME_ICONS / GAME_LIBRARY.

// ---------- the secret: five quick taps ----------
// Counts taps outside dialogs and form controls, so ticking off groceries fast never opens it.
let taps = [];
document.addEventListener('pointerdown', e => {
  if (e.button > 0 || document.body.classList.contains('mode-screen')) return;
  if (e.target.closest('dialog, input, textarea, select, label, #restock-list')) { taps = []; return; }
  const now = e.timeStamp;
  taps = [...taps.filter(t => now - t < 1500), now];
  if (taps.length < 5) return;
  taps = [];
  showTab('games');
  toast('Games mode ♠');
});

// ---------- icons ----------
// The game icons join the page's sprite as #gi-NAME.
$('svg symbol').parentNode.insertAdjacentHTML('beforeend', Object.entries(GAME_ICONS)
  .map(([k, [, paths]]) => `<symbol id="gi-${k}" viewBox="0 0 24 24">${paths}</symbol>`).join(''));
const gicon = name => `<svg class="i"><use href="#gi-${GAME_ICONS[name] ? name : 'cards'}"/></svg>`;
const gtile = (g, cls = '') => `<span class="gtile ${cls}">${gicon(g?.icon)}</span>`;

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
const ruleLine = g => g.scoring === 'win' ? 'Just who won'
  : [g.target ? `First to ${g.target.toLocaleString()}` : 'Points', g.low_wins ? 'low score wins' : ''].filter(Boolean).join(' · ');
const minutes = secs => secs < 90 ? '1 min' : secs < 5400 ? `${Math.round(secs / 60)} min` : `${(secs / 3600).toFixed(1)} hr`;
// Games in the order you last played them, then the ones you haven't.
const recentGames = () => [...new Set(S.plays.map(p => p.game_id))].map(game).filter(Boolean);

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

  // By game: only what was played in the range, most played first. The full list lives in the Games sheet.
  const played = [...Map.groupBy(plays, p => p.game_id)].filter(([gid]) => game(gid)).sort((x, y) => y[1].length - x[1].length);
  $('#games-by-game').hidden = !S.games.length;
  $('#all-games').textContent = `All ${S.games.length} game${S.games.length === 1 ? '' : 's'}`;
  $('#games-list').innerHTML = !played.length ? `<div class="row quiet-row"><div class="grow"><div class="sub">Nothing played ${when}.</div></div></div>`
    : played.map(([gid, gp]) => {
      const g = game(gid), t = tally(gp), n = gp.length;
      return `<div class="row game-row" data-id="${g.id}">
        ${gtile(g, 'ico')}
        <div class="grow"><div class="name">${esc(g.name)}</div>
          <div class="sub">${n} played ${when}${t.ties ? ` · ${t.ties} tie${t.ties > 1 ? 's' : ''}` : ''}</div></div>
        <div class="record" aria-label="${esc(`${a.name} ${t.w[a.id]}, ${b.name} ${t.w[b.id]}`)}">
          <span class="nums"><b data-person="${pnum(a.id)}">${t.w[a.id]}</b>–<b data-person="${pnum(b.id)}">${t.w[b.id]}</b></span>
          <span class="mini"><i data-person="${pnum(a.id)}" style="flex:${t.w[a.id]}"></i><i class="tie" style="flex:${t.ties}"></i><i data-person="${pnum(b.id)}" style="flex:${t.w[b.id]}"></i></span>
        </div>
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
      ${gtile(g, 'ico')}
      <div class="grow"><div class="name">${esc(g?.name ?? 'Game')}</div>
        <div class="sub">${p.winner ? `${esc(does(p.winner, 'win'))}` : 'Tie'} · ${p.date === today() ? 'today' : fmtDay(p.date)}${p.rounds?.length > 1 ? ` · ${p.rounds.length} rounds` : ''}${p.duration ? ` · ${minutes(p.duration)}` : ''}</div></div>
      ${score ? `<div class="amt">${score}</div>` : ''}
    </div>`;
  }).join('');

  $('#games-empty').hidden = S.games.length > 0;
  $('#games-cal-group').hidden = !S.games.length;
  renderCalendar();
  $('#score-game').disabled = $('#random-game').disabled = !S.games.length;
  const resume = currentDraft();
  $('#score-game-label').textContent = resume ? `Back to ${game(resume.game_id).name}` : 'Score a game';

  // Keep open sheets in step with changes from the other phone (or an icon the model just picked).
  if ($('#games-sheet').open) renderSheet();
  if ($('#play-dialog').open && play && game(play.game_id)) scorerHeader();
  if ($('#game-dialog').open && editing) renderIconNow();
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
  return `${who(r.winner.id, true)} ${date === today() ? (isMe(r.winner.id) ? 'are' : 'is') + ' up' : 'won the day'} ${lead}`;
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
      ${r.winner ? `data-person="${pnum(r.winner.id)}"` : ''} style="grid-row:${d.getDay() + 2};grid-column:${col + 2}"
      ${date === calDay ? 'aria-pressed="true"' : ''} aria-label="${esc(`${fmtDay(date)}: ${dayLine(date, r)}`)}"></button>`);
  }
  // Drop a month label that would sit on top of the one before it.
  const labels = months.filter(([c], i) => i === 0 ? months.length < 2 || months[1][0] - c >= 3 : true);
  $('#games-cal').innerHTML = `<div class="cal-grid" style="--cols:${col + 1}">
    ${labels.map(([c, m]) => `<span class="cal-month" style="grid-column:${c + 2}">${esc(m)}</span>`).join('')}
    <span class="cal-wd-bg"></span>${['Mon', 'Wed', 'Fri'].map((l, i) => `<span class="cal-wd" style="grid-row:${i * 2 + 3}">${l}</span>`).join('')}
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

// ---------- the Games sheet: your games and the library ----------
// mode 'pick' chooses a game to play (onPick gets its id); 'manage' edits the list.
let sheetMode = 'manage', onPick = null;
const norm = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const KINDS = [...new Set(GAME_LIBRARY.map(l => l[1]))];

function openSheet(mode, pick) {
  sheetMode = mode;
  onPick = pick || null;
  $('#gs-title').textContent = mode === 'pick' ? 'Pick a game' : 'Games';
  $('#gs-q').value = '';
  renderSheet();
  const d = $('#games-sheet');
  d.returnValue = '';
  d.showModal();
  $('#gs-list').scrollTop = 0;
  // Typing straight away is the fast path on a computer; on a phone the keyboard would cover the list.
  if (matchMedia('(pointer: fine)').matches) $('#gs-q').focus();
}

function renderSheet() {
  const q = norm($('#gs-q').value);
  const hit = s => norm(s).includes(q);
  const stats = S.game_stats || {};
  const owned = new Set(S.games.map(g => norm(g.name)));
  const mine = S.games.filter(g => hit(g.name));
  const lib = GAME_LIBRARY.filter(l => !owned.has(norm(l[0])) && (hit(l[0]) || hit(l[1])));
  const exact = q && (owned.has(q) || GAME_LIBRARY.some(l => norm(l[0]) === q));
  const pickMode = sheetMode === 'pick';

  const mineRow = g => {
    const s = stats[g.id];
    const sub = s ? `${s.n} played · last ${s.last === today() ? 'today' : fmtDay(s.last)}` : ruleLine(g);
    return `<div class="row gs-row" data-id="${g.id}" role="button" tabindex="0">
      ${gtile(g, 'ico')}
      <div class="grow"><div class="name">${esc(g.name)}</div><div class="sub">${esc(sub)}</div></div>
      ${pickMode ? '' : `<span class="gs-chev">${icon('pencil')}</span>`}
    </div>`;
  };
  const libRow = l => `<div class="row gs-lib" data-lib="${esc(l[0])}" role="button" tabindex="0">
      <span class="gtile ico">${gicon(l[5])}</span>
      <div class="grow"><div class="name">${esc(l[0])}</div><div class="sub">${esc(l[6])}</div></div>
      <span class="gs-add" aria-label="Add ${esc(l[0])}">${icon('plus')}</span>
    </div>`;
  const group = (title, count, rows) => rows ? `<div class="group"><div class="group-head"><h2>${title}</h2>${count != null ? `<span class="count">${count}</span>` : ''}</div><div class="list">${rows}</div></div>` : '';

  const recent = pickMode && !q ? recentGames().slice(0, 4) : [];
  const out = [];
  if (pickMode && !q && S.games.length > 1) out.push(`<button type="button" class="gs-random" id="gs-random">
      <span class="gtile">${gicon('dice')}</span><span><strong>Shuffle</strong><span class="muted small">Let the deck decide what you play.</span></span></button>`);
  if (q && !exact) out.push(`<div class="list"><div class="row gs-custom" role="button" tabindex="0"><span class="gtile ico">${icon('plus')}</span>
      <div class="grow"><div class="name">Add “${esc($('#gs-q').value.trim())}”</div><div class="sub">A game that isn't in the library</div></div></div></div>`);
  out.push(group('Recent', null, recent.map(mineRow).join('')));
  out.push(group(pickMode && recent.length ? 'All your games' : 'Your games', mine.length || null, mine.map(mineRow).join('')));
  if (!q) out.push(`<p class="gs-note">${pickMode ? 'Or add one from the library below.' : 'Tap a game to edit it. Add more from the library below.'}</p>`);
  for (const k of KINDS) {
    const rows = lib.filter(l => l[1] === k);
    out.push(group(q ? `Library · ${esc(k)}` : esc(k), rows.length || null, rows.map(libRow).join('')));
  }
  if (q && !mine.length && !lib.length && exact) out.push(`<p class="gs-note">You already have that one.</p>`);
  $('#gs-list').innerHTML = out.join('');
}

$('#gs-q').oninput = () => { renderSheet(); $('#gs-list').scrollTop = 0; };
$('#gs-q').onkeydown = e => {
  // Enter picks the first match.
  if (e.key !== 'Enter') return;
  e.preventDefault();
  $('#gs-list .gs-row, #gs-list .gs-custom, #gs-list .gs-lib')?.click();
};
$('#gs-list').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button]')) { e.preventDefault(); e.target.click(); } });
$('#gs-list').addEventListener('click', async e => {
  if (e.target.closest('#gs-random')) {
    const pick = onPick;
    $('#games-sheet').close();
    return pick ? pick(randomGame(play?.game_id), true) : openPlay(randomGame(), { shuffle: true });
  }
  const mine = e.target.closest('.gs-row');
  if (mine) {
    const g = game(mine.dataset.id);
    if (sheetMode === 'pick') { const pick = onPick; $('#games-sheet').close(); return pick(g.id); }
    return openGame(g);
  }
  if (e.target.closest('.gs-custom')) return openGame(null, $('#gs-q').value.trim());
  const lib = e.target.closest('.gs-lib');
  if (lib) {
    lib.classList.add('adding');
    try { await act('POST', '/api/games', { name: lib.dataset.lib }); }
    catch (err) { lib.classList.remove('adding'); return toast(err.message); }
    return gameAdded(S.added);
  }
});
// After adding: picking hands the new game straight to the scorer; managing just says so.
function gameAdded(id) {
  const g = game(id);
  if (sheetMode === 'pick' && onPick && $('#games-sheet').open) { const pick = onPick; $('#games-sheet').close(); return pick(id); }
  toast(`${g.name} added`, () => act('DELETE', `/api/games/${id}`));
}
$('#open-library').onclick = () => openSheet('manage');
$('#all-games').onclick = () => openSheet('manage');
$('#empty-library').onclick = () => openSheet('manage');

// ---------- one game: record, bests, recent ----------
function openDetail(g) {
  const s = S.game_stats?.[g.id] || { n: 0, wins: {}, ties: 0, best: {}, timed: 0 };
  const [a, b] = pair();
  const wa = s.wins[a.id] || 0, wb = s.wins[b.id] || 0;
  const recent = S.plays.filter(p => p.game_id === g.id).slice(0, 6);
  $('#gd-icon').innerHTML = gicon(g.icon);
  $('#gd-title').textContent = g.name;
  $('#gd-sub').textContent = ruleLine(g);
  const side = p => `<div class="side" data-person="${pnum(p.id)}"><span class="who"><span class="dot"></span>${esc(who(p.id, true))}</span><strong>${s.wins[p.id] || 0}</strong></div>`;
  const facts = [
    ['Played', s.n ? `${s.n}${s.ties ? ` · ${s.ties} tie${s.ties > 1 ? 's' : ''}` : ''}` : 'Not yet'],
    s.last && ['Last played', s.last === today() ? 'Today' : fmtDay(s.last)],
    g.scoring === 'points' && Object.keys(s.best).length && [g.low_wins ? 'Lowest score' : 'Best score',
      pair().filter(p => p.id in s.best).map(p => `<span data-person="${pnum(p.id)}"><span class="dot"></span>${s.best[p.id].toLocaleString()}</span>`).join(' ')],
    s.timed && ['Usually takes', minutes(s.secs / s.timed)],
  ].filter(Boolean);
  $('#gd-body').innerHTML = `
    <div class="gd-record"><div class="faceoff">${side(a)}<span class="vs">all time</span>${side(b)}</div>
      <div class="tug">${s.n ? `<span data-person="${pnum(a.id)}" style="flex:${wa}"></span>${s.ties ? `<span class="tie" style="flex:${s.ties}"></span>` : ''}<span data-person="${pnum(b.id)}" style="flex:${wb}"></span>` : '<span class="tie" style="flex:1"></span>'}</div></div>
    <dl class="gd-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    ${recent.length ? `<div class="group"><div class="group-head"><h2>Recent</h2></div><div class="list">${recent.map(p => {
      const t = p.rounds && totals(p.rounds);
      return `<div class="row" ${p.winner ? `data-person="${pnum(p.winner)}"` : ''}><span class="dot gd-dot"></span>
        <div class="grow"><div class="name">${p.winner ? esc(does(p.winner, 'win')) : 'Tie'}</div><div class="sub">${p.date === today() ? 'Today' : fmtDay(p.date)}${p.duration ? ` · ${minutes(p.duration)}` : ''}</div></div>
        ${t ? `<div class="amt">${pair().map(x => t[x.id]).join('–')}</div>` : ''}</div>`;
    }).join('')}</div></div>` : ''}`;
  const d = $('#game-detail');
  d.returnValue = '';
  d.onclose = () => {
    if (d.returnValue === 'edit') openGame(g);
    if (d.returnValue === 'play') openPlay(g.id);
  };
  d.showModal();
}

// ---------- adding and editing a game ----------
let editing = null, iconChoice = null; // iconChoice: a name, 'auto' (hand back to the model) or null (unchanged)
function openGame(g, name = '') {
  editing = g || { new: true };
  iconChoice = null;
  const f = $('#game-form'), d = $('#game-dialog');
  const lib = !g && GAME_LIBRARY.find(l => norm(l[0]) === norm(name));
  $('#game-title').textContent = g ? 'Edit game' : 'Add a game';
  f.name.value = g?.name || name;
  const scoring = g?.scoring || lib?.[2] || 'points';
  $('#g-scoring').innerHTML = pills('scoring', [['points', 'Keep points'], ['win', 'Just who won']], scoring);
  f.low_wins.checked = !!(g ? g.low_wins : lib?.[3]);
  f.target.value = (g ? g.target : lib?.[4]) || '';
  $('#g-points-fields').hidden = scoring !== 'points';
  $('#g-icons').innerHTML = Object.entries(GAME_ICONS).map(([k, [hint]]) =>
    `<label title="${esc(hint)}"><input type="radio" name="icon" value="${k}" ${g?.icon_by === 'you' && g.icon === k ? 'checked' : ''} aria-label="${esc(k)}"><span>${gicon(k)}</span></label>`).join('');
  renderIconNow();
  $('#game-delete').hidden = !g;
  $('#game-save').textContent = g ? 'Save' : 'Add game';
  $('#game-error').textContent = '';
  d.returnValue = '';
  d.showModal();
  watchIcon();
  if (!g && !name) f.name.focus();
  d.onclose = async () => {
    const was = editing;
    editing = null;
    if (d.returnValue !== 'delete') return;
    const n = S.game_stats?.[was.id]?.n || 0;
    if (n && !await confirmBox(`Delete ${was.name}?`, `Its ${n} recorded game${n === 1 ? '' : 's'} go too. You can bring it back from History.`, 'Delete')) return;
    await act('DELETE', `/api/games/${was.id}`);
    toast(`${was.name} deleted`, () => act('POST', '/api/restore', { table: 'games', id: was.id }));
  };
  $('#game-save').onclick = async ev => {
    ev.preventDefault();
    const body = { name: f.name.value, scoring: f.scoring.value, low_wins: f.low_wins.checked, target: f.target.value, ...(iconChoice && { icon: iconChoice }) };
    try {
      await act(g ? 'PATCH' : 'POST', g ? `/api/games/${g.id}` : '/api/games', body);
    } catch (err) { return $('#game-error').textContent = err.message; }
    d.close('save');
    if (g) toast('Game updated');
    else gameAdded(S.added);
  };
}
// What the icon is now and who chose it.
function renderIconNow() {
  const g = editing?.id && game(editing.id);
  const choice = iconChoice && iconChoice !== 'auto' ? iconChoice : null;
  const shown = choice || (iconChoice === 'auto' ? null : g?.icon);
  const by = choice ? 'Your pick' : iconChoice === 'auto' || !g ? 'Your Mac’s AI picks one when you save'
    : g.icon_by === 'ai' ? 'Picked by your Mac’s AI' : g.icon_by === 'you' ? 'You picked this' : 'Your Mac’s AI is picking one…';
  const canAuto = choice || (g && g.icon_by === 'you' && iconChoice !== 'auto');
  $('#g-icon-now').innerHTML = `<span class="gtile lg ${shown ? '' : 'pending'}">${shown ? gicon(shown) : gicon('sparkles')}</span>
    <span class="muted small">${by}</span>
    ${canAuto ? `<button type="button" class="btn" data-variant="ghost" data-size="sm" id="g-icon-auto">${gicon('sparkles')}Let AI pick</button>` : ''}`;
  if (!iconWatch) watchIcon();
}
// The app stops syncing while a dialog is open; keep checking while the model is still picking.
let iconWatch = null;
function watchIcon() {
  clearTimeout(iconWatch);
  iconWatch = null;
  const g = editing?.id && game(editing.id);
  if (!$('#game-dialog').open || !g || g.icon_by !== 'guess') return;
  iconWatch = setTimeout(async () => {
    try { S = await api('GET', '/api/state'); render(); } catch {}
    watchIcon();
  }, 2500);
}
$('#g-icons').onchange = e => { iconChoice = e.target.value; renderIconNow(); };
$('#g-icon-now').onclick = e => {
  if (!e.target.closest('#g-icon-auto')) return;
  iconChoice = 'auto';
  $$('#g-icons input').forEach(i => { i.checked = false; });
  renderIconNow();
};
$('#g-scoring').onchange = e => { $('#g-points-fields').hidden = e.target.value !== 'points'; };

// ---------- scoring, full screen ----------
// Points games: tap a side for +1 (or −1 on its left half), hold for ±10, round by round.
// Each game keeps its own draft, so switching games or closing the app loses nothing.
const DRAFTS = 'game-drafts';
const loadDrafts = () => { try { return JSON.parse(store.get(DRAFTS)) || {}; } catch { return {}; } };
const started = p => p.rounds.some(r => Object.values(r).some(v => v !== '' && v != null && Number(v) !== 0));
function saveDraft() {
  if (!play || play.saved) return;
  const all = loadDrafts();
  if (play && started(play)) all[play.game_id] = { ...play, touched: Date.now() }; else if (play) delete all[play.game_id];
  store.set(DRAFTS, JSON.stringify(all));
}
function dropDraft(id) { const all = loadDrafts(); delete all[id]; store.set(DRAFTS, JSON.stringify(all)); }
// A game left mid-way in the last 12 hours.
function currentDraft() {
  const d = Object.values(loadDrafts()).filter(x => game(x.game_id) && Date.now() - x.touched < 12 * 3600e3).sort((x, y) => y.touched - x.touched)[0];
  return d || null;
}
// Before drafts were kept per game there was just one.
try {
  const old = JSON.parse(store.get('game-draft'));
  if (old?.game_id) store.set(DRAFTS, JSON.stringify({ ...loadDrafts(), [old.game_id]: { started: Date.now(), ...old, touched: Date.now() } }));
  localStorage.removeItem('game-draft');
} catch {}
const freshPlay = id => ({ game_id: id, rounds: [{}], started: Date.now() });
const playFor = id => loadDrafts()[id] || freshPlay(id);

let play = null, undoStack = [], lastSaved = null, wakeLock = null, clockTimer = null;
let view = store.get('scorer-view') === 'sheet' ? 'sheet' : 'tap';
let flip = store.get('scorer-flip') === '1';

// What "Score a game" opens: a game in progress, else the last one played.
const defaultGame = () => currentDraft()?.game_id || recentGames()[0]?.id || game(store.get('last-game'))?.id || S.games[0].id;
function randomGame(not) {
  const pool = S.games.length > 1 ? S.games.filter(g => g.id !== Number(not)) : S.games;
  return pool[Math.floor(Math.random() * pool.length)].id;
}

function openPlay(gameId, { shuffle = false } = {}) {
  if (!S.games.length) return openSheet('manage');
  play = playFor(Number(gameId) || defaultGame());
  undoStack = [];
  $('#p-date').value = today();
  $('#play-error').textContent = '';
  $('#sc-result').hidden = true;
  closeMenu();
  const d = $('#play-dialog');
  if (!d.open) d.showModal();
  renderPlay();
  keepAwake();
  clearInterval(clockTimer);
  clockTimer = setInterval(tickClock, 1000);
  if (shuffle) shuffleTo(play.game_id);
}
$('#play-dialog').addEventListener('close', () => {
  saveDraft();
  clearInterval(clockTimer);
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  renderGames();
});
$('#sc-close').onclick = () => $('#play-dialog').close();

// Keep the screen on while a game is being scored.
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && $('#play-dialog').open) keepAwake(); });

function scorerHeader() {
  const g = game(play.game_id);
  $('#sc-game-icon').innerHTML = gicon(g.icon);
  $('#sc-game-name').textContent = g.name;
  $('#sc-game').setAttribute('aria-label', `${g.name}. Change game`);
}

function tickClock() {
  const g = play && game(play.game_id);
  const show = g?.scoring === 'points' && started(play);
  $('#sc-clock').textContent = show ? clock(Date.now() - play.started) : '';
}
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };

// Top of the screen is the other person, bottom is whoever holds the phone.
const seats = () => { const ps = peopleMeFirst(); return { near: ps[0], far: ps[1] }; };

function renderPlay() {
  const g = game(play.game_id);
  scorerHeader();
  const d = $('#play-dialog');
  d.dataset.kind = g.scoring;
  d.dataset.view = view;
  d.classList.toggle('flip', flip);
  $('#sc-view').setAttribute('aria-checked', view === 'sheet');
  $('#sc-flip').setAttribute('aria-checked', flip);
  $('#sc-view').hidden = g.scoring !== 'points';
  const { near, far } = seats();

  if (g.scoring === 'win') {
    const winBtn = (p, cls) => `<button type="button" class="sc-panel sc-win ${cls}" data-winner="${p.id}" data-person="${pnum(p.id)}">
      <span class="avatar-btn" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span><strong>${esc(does(p.id, 'win'))}</strong><span class="muted small">Tap to save</span></button>`;
    $('#play-body').innerHTML = `${winBtn(far, 'far')}<div class="sc-mid"><span class="sc-round">Who won?</span>
      <button type="button" class="btn" data-variant="outline" data-size="sm" data-winner="">It's a tie</button></div>${winBtn(near, 'near')}`;
    $('#play-save').hidden = true;
    tickClock();
    return;
  }
  $('#play-save').hidden = false;
  if (view === 'sheet') return renderSheetView();

  const panel = (p, cls) => `<div class="sc-panel ${cls}" data-person="${pnum(p.id)}" data-pid="${p.id}">
    <button type="button" class="sc-zone minus" data-pid="${p.id}" data-dir="-1" aria-label="Take a point from ${esc(who(p.id))}"><span aria-hidden="true">−</span></button>
    <button type="button" class="sc-zone plus" data-pid="${p.id}" data-dir="1" aria-label="Add a point for ${esc(who(p.id))}"><span aria-hidden="true">+</span></button>
    <div class="sc-info" aria-live="polite">
      <span class="who"><span class="dot"></span>${esc(who(p.id, true))}</span>
      <strong class="sc-total"></strong>
      <span class="sc-delta"></span>
      <span class="sc-target"><i></i></span>
    </div>
  </div>`;
  $('#play-body').innerHTML = `${panel(far, 'far')}
    <div class="sc-mid">
      <button type="button" class="btn" data-variant="ghost" data-size="icon" id="sc-undo" aria-label="Undo">${icon('undo')}</button>
      <span class="sc-round"></span>
      <button type="button" class="btn" data-variant="outline" data-size="sm" id="sc-next">Next round</button>
    </div>
    ${panel(near, 'near')}`;
  updateScores();
}

// Totals, this round's change, who's leading and the "play to" bar, without redrawing the panels.
function updateScores() {
  const g = game(play.game_id), t = totals(play.rounds), ps = S.people;
  const cur = play.rounds.at(-1);
  const any = started(play);
  const best = (g.low_wins ? Math.min : Math.max)(...ps.map(p => t[p.id]));
  const top = ps.filter(p => t[p.id] === best);
  // Someone reached the target: the game's over (with low-wins games, whoever hit it loses).
  const over = g.target > 0 && ps.some(p => t[p.id] >= g.target);
  for (const p of ps) {
    const el = $(`#play-body .sc-panel[data-pid="${p.id}"]`); if (!el) continue;
    el.querySelector('.sc-total').textContent = t[p.id].toLocaleString();
    const dv = Number(cur[p.id]) || 0;
    el.querySelector('.sc-delta').textContent = dv ? `${dv > 0 ? '+' : '−'}${Math.abs(dv)} this round` : '';
    el.toggleAttribute('data-leading', any && top.length === 1 && top[0] === p);
    const bar = el.querySelector('.sc-target');
    bar.hidden = !g.target;
    if (g.target) bar.firstElementChild.style.width = `${Math.max(0, Math.min(100, t[p.id] / g.target * 100))}%`;
  }
  const round = `Round ${play.rounds.length}`;
  $('#play-body .sc-round') && ($('#play-body .sc-round').textContent = over
    ? `${top.length === 1 ? `${does(top[0].id, 'win')}!` : 'Tied at the end'}`
    : g.target ? `${round} · to ${g.target.toLocaleString()}` : round);
  $('#play-body .sc-mid')?.toggleAttribute('data-over', over);
  if ($('#sc-undo')) $('#sc-undo').disabled = !undoStack.length;
  if ($('#sc-next')) $('#sc-next').disabled = !Object.values(cur).some(v => Number(v));
  $('#play-save').textContent = !any ? 'Save' : top.length > 1 ? 'Save tie' : `Save · ${does(top[0].id, 'win')}`;
  $('#play-save').disabled = !any;
  $('#play-save').toggleAttribute('data-ready', over);
  tickClock();
}

function addPoints(pid, delta, zone) {
  const r = play.rounds.at(-1);
  r[pid] = (Number(r[pid]) || 0) + delta;
  undoStack.push({ round: play.rounds.length - 1, pid, delta });
  saveDraft();
  updateScores();
  navigator.vibrate?.(Math.abs(delta) > 1 ? 18 : 8);
  // A little "+10" that floats up from where you tapped.
  const pop = document.createElement('span');
  pop.className = 'sc-pop';
  pop.textContent = `${delta > 0 ? '+' : '−'}${Math.abs(delta)}`;
  zone.append(pop);
  pop.addEventListener('animationend', () => pop.remove());
  const total = zone.closest('.sc-panel').querySelector('.sc-total');
  total.classList.remove('bump'); void total.offsetWidth; total.classList.add('bump');
}

// Tap = ±1, hold = ±10 straight away and again every half second while held.
let hold = null;
$('#play-body').addEventListener('pointerdown', e => {
  const z = e.target.closest('.sc-zone'); if (!z || e.button > 0) return;
  e.preventDefault();
  z.setPointerCapture?.(e.pointerId);
  const pid = Number(z.dataset.pid), dir = Number(z.dataset.dir);
  hold = { z, pid, dir, fired: false, id: e.pointerId };
  z.classList.add('down');
  const step = () => { hold.fired = true; addPoints(pid, dir * 10, z); hold.t = setTimeout(step, 500); };
  hold.t = setTimeout(step, 420);
});
const endHold = commit => e => {
  if (!hold || e.pointerId !== hold.id) return;
  clearTimeout(hold.t);
  hold.z.classList.remove('down');
  if (commit && !hold.fired) addPoints(hold.pid, hold.dir, hold.z);
  hold = null;
};
$('#play-body').addEventListener('pointerup', endHold(true));
$('#play-body').addEventListener('pointercancel', endHold(false));
$('#play-dialog').addEventListener('contextmenu', e => { if (e.target.closest('.sc-zone, .sc-win')) e.preventDefault(); });

$('#play-body').addEventListener('click', e => {
  // Keyboard presses (no pointer) on a zone count as taps.
  const z = e.target.closest('.sc-zone');
  if (z && e.detail === 0) return addPoints(Number(z.dataset.pid), Number(z.dataset.dir), z);
  if (e.target.closest('#sc-undo')) return undo();
  if (e.target.closest('#sc-next')) return nextRound();
  if (e.target.closest('#add-round')) return addRound();
  const x = e.target.closest('.round .x');
  if (x) {
    play.rounds.splice(Number(x.closest('.round').dataset.i), 1);
    saveDraft();
    return renderPlay();
  }
  const w = e.target.closest('[data-winner]');
  if (w) return savePlay({ winner: w.dataset.winner === '' ? null : Number(w.dataset.winner) });
});

function nextRound() {
  if (!Object.values(play.rounds.at(-1)).some(v => Number(v))) return;
  play.rounds.push({});
  undoStack.push({ next: true });
  saveDraft();
  updateScores();
  $('#play-body .sc-round')?.animate([{ transform: 'scale(1.15)' }, { transform: 'none' }], { duration: 250, easing: 'ease-out' });
}
function undo() {
  const u = undoStack.pop(); if (!u) return;
  if (u.next) { if (!Object.values(play.rounds.at(-1)).some(v => Number(v))) play.rounds.pop(); }
  else if (play.rounds[u.round]) play.rounds[u.round][u.pid] = (Number(play.rounds[u.round][u.pid]) || 0) - u.delta;
  saveDraft();
  updateScores();
}

// The round sheet: type each round's points instead of tapping.
function renderSheetView() {
  const ps = peopleMeFirst();
  $('#play-body').innerHTML = `<div class="sc-sheet">
    <div class="scoreboard" aria-live="polite"></div>
    <div class="rounds">
      <div class="round head"><span></span>${ps.map(p => `<span data-person="${pnum(p.id)}">${esc(who(p.id, true))}</span>`).join('')}<span></span></div>
      ${play.rounds.map((r, i) => `<div class="round" data-i="${i}"><span class="rn">${i + 1}</span>
        ${ps.map(p => `<input type="number" class="input" data-pid="${p.id}" value="${esc(r[p.id] ?? '')}" placeholder="0" enterkeyhint="next"
          aria-label="Round ${i + 1}, ${esc(who(p.id, true))}">`).join('')}
        ${play.rounds.length > 1 ? `<button type="button" class="btn x" data-variant="ghost" data-size="icon-sm" aria-label="Remove round ${i + 1}">${icon('x')}</button>` : '<span></span>'}</div>`).join('')}
    </div>
    <button type="button" id="add-round" class="btn" data-variant="outline">${icon('plus')}Add round</button></div>`;
  renderScoreboard();
}
function renderScoreboard() {
  const g = game(play.game_id), t = totals(play.rounds), ps = peopleMeFirst();
  const best = (g.low_wins ? Math.min : Math.max)(...ps.map(p => t[p.id]));
  const any = started(play);
  const top = ps.filter(p => t[p.id] === best);
  $('#play-body .scoreboard').innerHTML = ps.map(p => `<div class="score" data-person="${pnum(p.id)}" ${any && top.length === 1 && top[0] === p ? 'data-leading' : ''}>
    <span class="who"><span class="dot"></span>${esc(who(p.id, true))}</span><strong>${t[p.id]}</strong></div>`).join('');
  $('#play-save').textContent = !any ? 'Save' : top.length > 1 ? 'Save tie' : `Save · ${does(top[0].id, 'win')}`;
  $('#play-save').disabled = !any;
  tickClock();
}
$('#play-body').addEventListener('input', e => {
  const inp = e.target.closest('.round input'); if (!inp) return;
  play.rounds[inp.closest('.round').dataset.i][inp.dataset.pid] = inp.value;
  saveDraft();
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
  saveDraft();
  renderPlay();
  $$('#play-body .round input').at(-2)?.focus();
}

// ---------- the header: switch game, shuffle, options ----------
function switchGame(id, shuffle = false) {
  saveDraft();
  play = playFor(id);
  undoStack = [];
  $('#play-error').textContent = '';
  renderPlay();
  if (shuffle) shuffleTo(id);
}
$('#sc-game').onclick = () => openSheet('pick', switchGame);
$('#sc-random').onclick = () => switchGame(randomGame(play.game_id), true);
$('#random-game').onclick = () => openPlay(randomGame(currentDraft()?.game_id), { shuffle: true });

// Flick through the games like a slot machine, slowing down onto the pick.
let shuffling = 0;
function shuffleTo(id) {
  if (S.games.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ticket = ++shuffling, btn = $('#sc-game');
  const target = game(id);
  const frames = [...Array(12)].map(() => S.games[Math.floor(Math.random() * S.games.length)]);
  btn.classList.add('shuffling');
  let i = 0;
  const step = () => {
    if (ticket !== shuffling) return;
    const g = i < frames.length ? frames[i] : target;
    $('#sc-game-icon').innerHTML = gicon(g.icon);
    $('#sc-game-name').textContent = g.name;
    if (i++ < frames.length) return setTimeout(step, 30 + i * i * 1.4);
    btn.classList.remove('shuffling');
    btn.animate([{ transform: 'scale(1.12)' }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2, 1.4, .4, 1)' });
    navigator.vibrate?.(20);
    scorerHeader();
  };
  step();
}

function closeMenu() { $('#sc-menu').hidden = true; $('#sc-more').setAttribute('aria-expanded', 'false'); }
$('#sc-more').onclick = e => {
  e.stopPropagation();
  const open = $('#sc-menu').hidden;
  $('#sc-menu').hidden = !open;
  $('#sc-more').setAttribute('aria-expanded', open);
};
$('#play-dialog').addEventListener('click', e => { if (!e.target.closest('#sc-menu, #sc-more')) closeMenu(); });
$('#sc-view').onclick = () => { view = view === 'sheet' ? 'tap' : 'sheet'; store.set('scorer-view', view); closeMenu(); renderPlay(); };
$('#sc-flip').onclick = () => { flip = !flip; store.set('scorer-flip', flip ? '1' : '0'); closeMenu(); renderPlay(); };
$('#sc-reset').onclick = () => {
  closeMenu();
  play = freshPlay(play.game_id);
  undoStack = [];
  dropDraft(play.game_id);
  renderPlay();
};

// ---------- saving ----------
$('#play-save').onclick = () => savePlay({ rounds: play.rounds });

async function savePlay(body) {
  const g = game(play.game_id);
  const timed = g.scoring === 'points' ? { duration: Math.round((Date.now() - play.started) / 1000) } : {};
  try {
    await act('POST', '/api/plays', { game_id: g.id, date: $('#p-date').value || today(), ...timed, ...body });
  } catch (err) { return $('#play-error').textContent = err.message; }
  const saved = S.plays.find(p => p.id === S.added);
  lastSaved = { play, id: S.added };
  dropDraft(g.id);
  play = { ...play, saved: true };
  store.set('last-game', g.id);
  showResult(saved, g);
}

// The result: who won, the score, the all-time record, and a rematch.
function showResult(p, g) {
  const t = p.rounds && totals(p.rounds);
  const order = p.winner ? [person(p.winner), ...S.people.filter(x => x.id !== p.winner)] : pair();
  const s = S.game_stats?.[g.id];
  const [a, b] = pair();
  const r = $('#sc-result');
  r.dataset.person = p.winner ? pnum(p.winner) : '';
  r.innerHTML = `<div class="res-card">
    <span class="gtile lg">${gicon(g.icon)}</span>
    <p class="res-game">${esc(g.name)}${p.duration ? ` · ${minutes(p.duration)}` : ''}</p>
    <h2>${p.winner ? esc(does(p.winner, 'win')) : "It's a tie"}</h2>
    ${t ? `<p class="res-score">${order.map(x => `<span data-person="${pnum(x.id)}">${t[x.id].toLocaleString()}</span>`).join('<i>–</i>')}</p>` : ''}
    ${s ? `<p class="res-record muted">All time: ${esc(who(a.id, true))} ${s.wins[a.id] || 0} – ${s.wins[b.id] || 0} ${esc(who(b.id, true))}</p>` : ''}
    <div class="res-actions">
      <button type="button" class="btn" data-variant="outline" id="res-done">Done</button>
      <button type="button" class="btn" id="res-again">${icon('repeat')}Rematch</button>
    </div>
    <button type="button" class="link" id="res-undo">Undo, that's wrong</button>
  </div>`;
  r.hidden = false;
  clearInterval(clockTimer);
  $('#res-again').focus();
}
$('#sc-result').addEventListener('click', async e => {
  if (e.target.closest('#res-done')) return $('#play-dialog').close();
  if (e.target.closest('#res-again')) return openPlay(play.game_id);
  if (e.target.closest('#res-undo')) {
    // Take the play back and put the scores where they were, to fix and save again.
    await act('DELETE', `/api/plays/${lastSaved.id}`);
    play = lastSaved.play;
    undoStack = [];
    saveDraft();
    $('#sc-result').hidden = true;
    clockTimer = setInterval(tickClock, 1000);
    renderPlay();
    toast('Taken back');
  }
});

$('#score-game').onclick = () => openPlay();
$('#games-list').addEventListener('click', e => {
  const row = e.target.closest('.game-row'); if (row) openDetail(game(row.dataset.id));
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
