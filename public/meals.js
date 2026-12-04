// Meals: dinners for the next week and what they need from the store. Reached from the
// List tab. Shares app.js's globals and dayStr/daysAgo from games.js.

const dayPlus = n => daysAgo(-n);
const dayName = d => d === today() ? 'today' : d === dayPlus(1) ? 'tomorrow'
  : new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'long' });
// "You're cooking" / "Hudson's cooking"; no cook means both of you.
const cookLine = m => m.cook == null ? 'Cooking together' : `${who(m.cook, true)}${isMe(m.cook) ? "'re" : "'s"} cooking`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function mealDay(d) {
  const day = new Date(d + 'T12:00');
  return `<span class="meal-day${d === today() ? ' today' : ''}" aria-hidden="true">
    <small>${day.toLocaleDateString(undefined, { weekday: 'short' })}</small><b>${day.getDate()}</b></span>`;
}
const mealRow = m => `<button type="button" class="row meal-row" data-id="${m.id}"${m.cook ? ` data-person="${pnum(m.cook)}"` : ''}>
    ${mealDay(m.date)}
    <span class="grow"><span class="name">${esc(m.name)}</span>
      <span class="sub">${esc(cookLine(m))}${m.ingredients.length ? ` · ${plural(m.ingredients.length, 'ingredient')}` : ''}${m.listed_at ? ' · on the list' : ''}</span></span>
  </button>`;

function renderMeals() {
  const end = dayPlus(6);
  const week = S.meals.filter(m => m.date >= today() && m.date <= end);
  const later = S.meals.filter(m => m.date > end);
  const tonight = week.filter(m => m.date === today());
  // The List tab's button names tonight's dinner when there is one.
  $('#open-meals-label').textContent = tonight.length ? tonight.map(m => m.name).join(', ') : 'Meals';
  $('#open-meals').setAttribute('aria-label', tonight.length ? `Meals. Tonight: ${tonight.map(m => m.name).join(', ')}` : 'Meals');

  $('#meals-week').innerHTML = Array.from({ length: 7 }, (_, i) => dayPlus(i)).map(d => {
    const ms = week.filter(m => m.date === d);
    return ms.length ? ms.map(mealRow).join('') : `<button type="button" class="row meal-row meal-empty" data-date="${d}" aria-label="Plan a meal for ${dayName(d)}">
      ${mealDay(d)}<span class="grow"><span class="name">Nothing planned</span></span>${icon('plus')}</button>`;
  }).join('');
  $('#meals-later-group').hidden = !later.length;
  $('#meals-later').innerHTML = later.map(mealRow).join('');

  // One tap for the week's shopping: every planned meal whose ingredients aren't on the list yet.
  const unlisted = week.filter(m => !m.listed_at && m.ingredients.length);
  $('#meals-shop').hidden = !unlisted.length;
  $('#meals-shop-label').textContent = unlisted.length === 1
    ? `Put ${unlisted[0].name} on the list` : `Put ${unlisted.length} meals on the list`;
}

$('#open-meals').onclick = () => showTab('meals');
$('#meal-new').onclick = () => openMeal(null, [0, 1, 2, 3, 4, 5, 6].map(dayPlus).find(d => !S.meals.some(m => m.date === d)) || today());
$('#tab-meals').addEventListener('click', e => {
  const r = e.target.closest('.meal-row'); if (!r) return;
  openMeal(S.meals.find(m => m.id === Number(r.dataset.id)), r.dataset.date);
});
$('#meals-shop').onclick = async e => {
  const ids = S.meals.filter(m => m.date >= today() && m.date <= dayPlus(6) && !m.listed_at && m.ingredients.length).map(m => m.id);
  e.currentTarget.disabled = true;
  try {
    await act('POST', '/api/meals/shop', { ids });
    toast(S.added ? `Added ${plural(S.added, 'thing')} to the list` : 'All of it is already on the list');
  } catch (err) { toast(err.message); }
  finally { $('#meals-shop').disabled = false; }
};

const ingLines = () => $('#m-ing').value.split('\n').map(s => s.trim()).filter(Boolean);

function openMeal(m, date) {
  const d = $('#meal-dialog');
  const o = other();
  $('#meal-title').textContent = m ? m.name : 'Plan a meal';
  $('#m-name').value = m?.name || '';
  $('#m-date').value = m?.date || date || today();
  $('#m-ing').value = (m?.ingredients || []).join('\n');
  $('#m-cook').innerHTML = pills('cook', [[me, who(me, true)], ['', 'Together'], [o.id, who(o.id, true)]], m ? m.cook ?? '' : me);
  $('#meal-book').innerHTML = S.meal_book.map(b => `<option value="${esc(b.name)}">`).join('');
  // Shopping for this week's meals by default; something planned further out can wait.
  $('#meal-form').shop.checked = !m?.listed_at && $('#m-date').value <= dayPlus(6);
  $('#m-shop-sub').textContent = m?.listed_at ? `Added ${ago(m.listed_at)}. Check to add anything that's missing again.`
    : 'Shared, sorted by aisle. Anything already on it is skipped.';
  $('#meal-delete').hidden = !m;
  $('#meal-save').textContent = m ? 'Save' : 'Plan it';
  $('#meal-error').textContent = '';
  d.returnValue = '';
  d.showModal();
  if (!m) $('#m-name').focus();

  d.onclose = async () => {
    if (d.returnValue !== 'delete') return;
    await act('DELETE', `/api/meals/${m.id}`);
    toast(`${m.name} is off the plan`, () => act('POST', '/api/restore', { table: 'meals', id: m.id }));
  };
  $('#meal-save').onclick = async ev => {
    ev.preventDefault();
    if (!$('#meal-form').reportValidity()) return;
    const body = { name: $('#m-name').value, date: $('#m-date').value, cook: $('#meal-form').cook.value || null, ingredients: ingLines() };
    try {
      await act(m ? 'PATCH' : 'POST', m ? `/api/meals/${m.id}` : '/api/meals', body);
      const id = m ? m.id : S.added;
      let added = 0;
      if ($('#meal-form').shop.checked && body.ingredients.length) { await act('POST', '/api/meals/shop', { ids: [id] }); added = S.added; }
      d.close('save');
      const what = m ? 'Saved' : `Planned for ${dayName(body.date)}`;
      toast(added ? `${what}. ${plural(added, 'thing')} added to the list` : what);
    } catch (err) { $('#meal-error').textContent = err.message; }
  };
}

// Picking a meal you've made before brings back its ingredients (unless you've started typing your own).
$('#m-name').addEventListener('input', () => {
  const b = S.meal_book.find(b => b.name.toLowerCase() === $('#m-name').value.trim().toLowerCase());
  if (b && !$('#m-ing').value.trim()) $('#m-ing').value = b.ingredients.join('\n');
});

// The local model writes a shopping list for the dish; anything you've typed stays.
$('#m-suggest').onclick = async e => {
  const b = e.currentTarget, name = $('#m-name').value.trim();
  if (!name) { $('#meal-error').textContent = 'Name the meal first, then ask for ingredients.'; return $('#m-name').focus(); }
  $('#meal-error').textContent = '';
  const label = b.innerHTML;
  b.disabled = true;
  b.innerHTML = `<svg class="i spin"><use href="#i-loader"/></svg>Thinking…`;
  try {
    const { ingredients } = await api('POST', '/api/meals/ingredients', { name });
    const have = ingLines(), seen = new Set(have.map(s => s.toLowerCase()));
    $('#m-ing').value = [...have, ...ingredients.filter(i => !seen.has(i.toLowerCase()))].join('\n');
  } catch (err) { $('#meal-error').textContent = `Couldn't get suggestions: ${err.message}`; }
  finally { b.disabled = false; b.innerHTML = label; }
};
