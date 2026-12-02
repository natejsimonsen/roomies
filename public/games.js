// Games mode: card games, who won them, and who's ahead. Hidden until someone taps
// five times quickly anywhere. Shares app.js's globals ($, S, me, who, act, ...).

// ---------- the secret: five quick taps ----------
// Counts taps outside dialogs and form controls, so ticking off groceries fast never opens it.
let taps = [];
document.addEventListener('pointerdown', e => {
  if (e.button > 0 || document.body.classList.contains('games-mode')) return;
  if (e.target.closest('dialog, input, textarea, select, label')) { taps = []; return; }
  const now = e.timeStamp;
  taps = [...taps.filter(t => now - t < 1500), now];
  if (taps.length < 5) return;
  taps = [];
  showTab('games');
  toast('Games mode ♠');
});
$('#games-exit').onclick = () => showTab('list');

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

  renderChart(plays);

  $('#games-by-game').hidden = !S.games.length;
  $('#games-list').innerHTML = S.games.map(g => {
    const gp = plays.filter(p => p.game_id === g.id);
    const t = tally(gp);
    const n = gp.length;
    return `<div class="row game-row" data-id="${g.id}">
      <span class="ico">${icon('spade')}</span>
      <div class="grow"><div class="name">${esc(g.name)}</div>
        <div class="sub">${n ? `${n} played ${when}` : `Not played ${when}`} · ${g.scoring === 'win' ? 'Win or lose' : g.low_wins ? 'Low score wins' : 'Points'}</div></div>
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
  $('#games-chart-group').hidden = !S.games.length;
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

// ---------- chart: the running lead ----------
// One line, one axis: wins(person 1) − wins(person 2), accumulated. Above the
// zero line is person 1's territory, below is person 2's, so the line reads as a tug-of-war.
function buckets(plays) {
  const asc = [...plays].reverse();
  if (range === 'today') return asc.map((p, i) => ({ label: `Game ${i + 1}`, tick: String(i + 1), plays: [p] }));
  const out = [];
  if (range === 'year') {
    for (let i = 51; i >= 0; i--) {
      const from = daysAgo(i * 7 + 6), to = daysAgo(i * 7);
      const d = new Date(from + 'T12:00');
      // Every other month, so twelve labels don't crowd a phone.
      out.push({ label: `Week of ${fmtDay(from)}`, tick: d.getDate() <= 7 && d.getMonth() % 2 === 0 ? d.toLocaleDateString(undefined, { month: 'short' }) : '',
        plays: asc.filter(p => p.date >= from && p.date <= to) });
    }
    // The first bucket sweeps up the day or so before the 52 weeks.
    out[0].plays = asc.filter(p => p.date <= daysAgo(51 * 7));
    return out;
  }
  const n = RANGES[range][1];
  for (let i = n; i >= 0; i--) {
    const day = daysAgo(i), d = new Date(day + 'T12:00');
    out.push({ label: i === 0 ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      tick: range === 'week' ? d.toLocaleDateString(undefined, { weekday: 'narrow' }) : (i % 7 === 0 ? fmtDay(day) : ''),
      plays: asc.filter(p => p.date === day) });
  }
  return out;
}

let chartData = null;
function renderChart(plays) {
  const box = $('#games-chart');
  const [a, b] = pair();
  const bs = buckets(plays);
  $('#games-chart-note').textContent = range === 'today' ? 'game by game' : range === 'year' ? 'by week' : 'by day';
  if (!plays.length || !bs.length) {
    chartData = null;
    box.innerHTML = `<div class="chart-empty">${range === 'today' ? 'Play a game and the race starts here.' : `Nothing played ${RANGE_WORDS[range]}.`}</div>`;
    return;
  }
  // Point 0 is the start line (even); each bucket moves the lead.
  let lead = 0;
  const pts = [{ lead: 0 }, ...bs.map(bk => { const t = tally(bk.plays); lead += t.w[a.id] - t.w[b.id]; return { ...bk, ...t, lead }; })];
  const W = Math.max(280, box.clientWidth || 320), H = 184;
  const pad = { l: 12, r: 36, t: 22, b: 26 };
  const max = Math.max(2, ...pts.map(p => Math.abs(p.lead)));
  const x = i => pad.l + (i / (pts.length - 1)) * (W - pad.l - pad.r);
  const y = v => pad.t + (1 - (v + max) / (2 * max)) * (H - pad.t - pad.b);
  const y0 = y(0);
  // Steps, not slopes: the lead only changes when a game ends.
  const path = pts.map((p, i) => i ? `H${x(i).toFixed(1)}V${y(p.lead).toFixed(1)}` : `M${x(0)},${y(0)}`).join('');
  const area = `${path}V${y0}H${x(0)}Z`;
  const last = pts.at(-1);
  const ticks = pts.map((p, i) => p.tick ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(p.tick)}</text>` : '').join('');
  const gridV = [max, -max].map(v => `<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`).join('');
  const endLabel = last.lead === 0 ? 'Even' : `+${Math.abs(last.lead)}`;
  box.innerHTML = `
    <div class="chart-legend"><span data-person="${pnum(a.id)}"><i></i>${esc(who(a.id, true))} ahead</span><span data-person="${pnum(b.id)}"><i></i>${esc(who(b.id, true))} ahead</span></div>
    <svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img"
      aria-label="${esc(`Running lead ${RANGE_WORDS[range]}: ${last.lead === 0 ? 'even' : `${(last.lead > 0 ? a : b).name} ahead by ${Math.abs(last.lead)}`}`)}">
      <defs>
        <clipPath id="clip-a"><rect x="0" y="0" width="${W}" height="${y0}"/></clipPath>
        <clipPath id="clip-b"><rect x="0" y="${y0}" width="${W}" height="${H - y0}"/></clipPath>
        <linearGradient id="fill-a" x1="0" y1="${y(max)}" x2="0" y2="${y0}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="var(--chart-1)" stop-opacity=".32"/><stop offset="1" stop-color="var(--chart-1)" stop-opacity=".04"/></linearGradient>
        <linearGradient id="fill-b" x1="0" y1="${y(-max)}" x2="0" y2="${y0}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="var(--chart-2)" stop-opacity=".32"/><stop offset="1" stop-color="var(--chart-2)" stop-opacity=".04"/></linearGradient>
      </defs>
      ${gridV}
      ${[max, -max].filter(v => Math.abs(y(v) - y(last.lead)) > 14).map(v => `<text class="ylab" x="${W - pad.r + 6}" y="${y(v) + 4}">+${max}</text>`).join('')}
      <path d="${area}" fill="url(#fill-a)" clip-path="url(#clip-a)"/>
      <path d="${area}" fill="url(#fill-b)" clip-path="url(#clip-b)"/>
      <line class="zero" x1="${pad.l}" x2="${W - pad.r}" y1="${y0}" y2="${y0}"/>
      <path class="lead a" d="${path}" clip-path="url(#clip-a)"/>
      <path class="lead b" d="${path}" clip-path="url(#clip-b)"/>
      <circle class="end" cx="${x(pts.length - 1)}" cy="${y(last.lead)}" r="4.5" data-side="${last.lead > 0 ? 'a' : last.lead < 0 ? 'b' : ''}"/>
      <text class="end-label" x="${x(pts.length - 1) + 9}" y="${y(last.lead) + 4}">${endLabel}</text>
      ${ticks}
      <line class="cross" x1="0" x2="0" y1="${pad.t - 6}" y2="${H - pad.b}" hidden/>
      <circle class="hover-dot" r="4.5" hidden/>
      <rect class="hit" x="0" y="0" width="${W}" height="${H}"/>
    </svg>
    <div class="chart-tip" hidden></div>`;
  chartData = { pts, x, y, a, b };
}

// Hover/scrub: nearest bucket, crosshair, and what happened in it.
function chartHover(e) {
  if (!chartData) return;
  const svg = $('#games-chart svg'); if (!svg) return;
  const { pts, x, y, a, b } = chartData;
  const r = svg.getBoundingClientRect();
  const px = e.clientX - r.left;
  let i = 1, best = Infinity;
  for (let k = 1; k < pts.length; k++) { const d = Math.abs(x(k) - px); if (d < best) { best = d; i = k; } }
  const p = pts[i];
  const cross = svg.querySelector('.cross'), dot = svg.querySelector('.hover-dot'), tip = $('#games-chart .chart-tip');
  cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.hidden = false;
  dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(p.lead)); dot.dataset.side = p.lead > 0 ? 'a' : p.lead < 0 ? 'b' : ''; dot.hidden = false;
  const g = range === 'today' && p.plays[0] && game(p.plays[0].game_id);
  tip.innerHTML = `<div class="tip-head">${esc(p.label)}${g ? ` · ${esc(g.name)}` : ''}</div>
    ${p.plays.length ? `<div class="tip-row" data-person="${pnum(a.id)}"><i></i>${esc(who(a.id, true))}<b>${p.w[a.id]}</b></div>
    <div class="tip-row" data-person="${pnum(b.id)}"><i></i>${esc(who(b.id, true))}<b>${p.w[b.id]}</b></div>
    ${p.ties ? `<div class="tip-row"><i class="tie"></i>Ties<b>${p.ties}</b></div>` : ''}` : '<div class="tip-row muted">No games</div>'}
    <div class="tip-foot">${p.lead === 0 ? 'Even' : `${esc(who((p.lead > 0 ? a : b).id, true))} +${Math.abs(p.lead)}`}</div>`;
  tip.hidden = false;
  const left = Math.min(Math.max(x(i) - tip.offsetWidth / 2, 0), r.width - tip.offsetWidth);
  tip.style.left = left + 'px';
}
function chartLeave() {
  const svg = $('#games-chart svg'); if (!svg) return;
  svg.querySelector('.cross').hidden = svg.querySelector('.hover-dot').hidden = true;
  $('#games-chart .chart-tip').hidden = true;
}
$('#games-chart').addEventListener('pointermove', chartHover);
$('#games-chart').addEventListener('pointerdown', chartHover);
$('#games-chart').addEventListener('pointerleave', chartLeave);
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => S && renderChart(inRange()), 150); });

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
  toast('Game deleted', () => act('POST', '/api/plays', { game_id: p.game_id, date: p.date, winner: p.winner, rounds: p.rounds }));
});
