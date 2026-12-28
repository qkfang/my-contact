// The list of people, the Today page, and the page as a whole.
import { openImport } from './import.js';
import { openIdentify } from './photos.js';
import { openAccess } from './access.js';
import { openPerson } from './person.js';
import { dayNumber, dueIn, graphOf, isoDay, nextBirthday } from './relations.js';
import {
  $, $$, api, attempt, avatar, formatDay, h, inDays, load, onChange, state, toast, today,
} from './ui.js';

const PAGE = 200;
const view = { type: 'today', group: undefined, query: '', sort: 'name', selected: new Set(), limit: PAGE };

const VIEWS = [
  { type: 'today', title: 'Today' },
  { type: 'all', title: 'Everyone' },
  { type: 'favorites', title: 'Favorites', filter: (c) => c.favorite },
  { type: 'birthdays', title: 'Birthdays', filter: (c) => c.birthday, sort: (c) => nextBirthday(c, today()).days, badge: (c) => nextBirthday(c, today()).days <= 30 },
  { type: 'touch', title: 'Keep in touch', filter: (c) => c.keepInTouchDays, sort: (c) => dueIn(c, today()), badge: (c) => dueIn(c, today()) < 0 },
];

const currentView = () => (view.type === 'group'
  ? { type: 'group', title: view.group, filter: (c) => c.groups.includes(view.group) }
  : VIEWS.find((v) => v.type === view.type));

const searchText = (c) => [
  c.name, c.nickname, c.relationship, c.howWeMet, c.company, c.jobTitle, c.notes, ...c.groups, ...c.links,
  ...c.emails.map((e) => e.value), ...c.addresses.map((a) => a.value),
  ...c.phones.flatMap((p) => [p.value, p.value.replace(/[^\d+]/g, '')]),
].join('\n').toLowerCase();

const byName = (a, b) => a.name.localeCompare(b.name);
const SORTS = {
  name: byName,
  recent: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  company: (a, b) => (a.company || '\uffff').localeCompare(b.company || '\uffff') || byName(a, b),
  contacted: (a, b) => a.lastContactedAt.localeCompare(b.lastContactedAt) || byName(a, b),
};

function visible() {
  const current = currentView();
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.contacts
    .filter((c) => (!current.filter || Boolean(current.filter(c))) && words.every((w) => searchText(c).includes(w)))
    .sort(current.sort ? (a, b) => current.sort(a) - current.sort(b) || byName(a, b) : SORTS[view.sort]);
}

function go(next) {
  Object.assign(view, { group: undefined, limit: PAGE }, next);
  view.selected.clear();
  render();
}

const phoneLink = (value) => h('a', { href: `tel:${value.replace(/[^\d+*#]/g, '')}` }, value);
const emailLink = (value) => h('a', { href: `mailto:${value}` }, value);

const birthdayText = (contact) => {
  const next = nextBirthday(contact, today());
  return `${formatDay(next.date, false)} · ${inDays(next.days)}${next.age ? ` · turns ${next.age}` : ''}`;
};
const dueText = (contact) => {
  const days = dueIn(contact, today());
  return days < 0 ? `Overdue ${-days} day${days === -1 ? '' : 's'}` : `Due ${inDays(days)}`;
};

function badge(contact) {
  if (view.type === 'birthdays') {
    const soon = nextBirthday(contact, today()).days <= 7;
    return h('span', { class: `badge ${soon ? 'soon' : ''}` }, birthdayText(contact));
  }
  if (view.type === 'touch') {
    return h('span', { class: `badge ${dueIn(contact, today()) < 0 ? 'soon' : ''}` }, dueText(contact));
  }
  return null;
}

async function bulk(action, ids, value) {
  await api('/contacts/bulk', { method: 'POST', body: { action, ids, value } });
  await load();
}

function row(contact) {
  const checkbox = h('input', {
    type: 'checkbox', 'aria-label': `Select ${contact.name}`, checked: view.selected.has(contact.id),
    onchange: (event) => {
      view.selected[event.target.checked ? 'add' : 'delete'](contact.id);
      renderSelection();
    },
  });
  const subtitle = [contact.relationship, [contact.jobTitle, contact.company].filter(Boolean).join(', ')]
    .filter(Boolean).join(' · ');
  return h('li', {},
    checkbox,
    avatar(contact),
    h('button', { type: 'button', class: 'who lines', onclick: attempt(() => openPerson(contact.id)) },
      h('strong', {}, contact.nickname ? `${contact.name} (${contact.nickname})` : contact.name),
      h('small', {}, subtitle)),
    h('span', { class: 'reach lines' },
      contact.phones[0] ? phoneLink(contact.phones[0].value) : null,
      contact.emails[0] ? emailLink(contact.emails[0].value) : null),
    h('span', { class: 'chips' }, badge(contact), contact.groups.slice(0, 3).map((g) => h('span', { class: 'chip' }, g))),
    view.type === 'touch'
      ? h('button', { type: 'button', onclick: attempt(() => openPerson(contact.id, 'activity')) }, 'Log contact')
      : null,
    h('button', {
      type: 'button', class: `icon star ${contact.favorite ? 'on' : ''}`, 'aria-pressed': String(contact.favorite),
      'aria-label': `Favorite ${contact.name}`,
      onclick: attempt(() => bulk(contact.favorite ? 'unfavorite' : 'favorite', [contact.id])),
    }, contact.favorite ? '★' : '☆'));
}

/* Today */

function card(title, people, detail, empty, more) {
  return h('section', { class: 'card' },
    h('header', {}, h('h2', {}, title), more),
    people.length
      ? h('ul', {}, people.map((c) => h('li', {},
        h('button', { type: 'button', onclick: attempt(() => openPerson(c.id)) },
          avatar(c), h('span', { class: 'lines' }, h('strong', {}, c.name), h('small', {}, detail(c)))))))
      : h('p', { class: 'empty' }, empty));
}

function renderToday() {
  const now = today();
  const people = state.contacts;
  const action = (label, note, run) => h('button', { type: 'button', class: 'action', onclick: attempt(run) },
    h('strong', {}, label), h('small', {}, note));
  const links = [...graphOf(people).values()].reduce((sum, edges) => sum + edges.length, 0) / 2;
  const birthdays = people.filter((c) => c.birthday && nextBirthday(c, now).days <= 30)
    .sort((a, b) => nextBirthday(a, now).days - nextBirthday(b, now).days);
  const overdue = people.filter((c) => c.keepInTouchDays && dueIn(c, now) <= 0)
    .sort((a, b) => dueIn(a, now) - dueIn(b, now));
  const recent = people.filter((c) => c.lastContactedAt)
    .sort((a, b) => b.lastContactedAt.localeCompare(a.lastContactedAt));
  const more = (type, count) => (count > 6
    ? h('button', { type: 'button', class: 'link', onclick: () => go({ type }) }, `All ${count}`)
    : null);
  const stat = (number, label) => h('span', { class: 'stat' }, h('strong', {}, String(number)), ` ${label}`);

  $('#today').replaceChildren(
    h('div', { class: 'actions-row' },
      action('Who’s in a photo?', 'Name the faces in any picture', openIdentify),
      action('Import contacts', 'CSV, Excel or vCard, and photos in bulk', openImport),
      action('Add person', 'One at a time', () => openPerson(null)),
      action('Connect AI agent', 'Ask about your people over MCP', openAccess)),
    h('p', { class: 'stats' },
      stat(people.length, people.length === 1 ? 'person' : 'people'),
      stat(links, links === 1 ? 'relationship' : 'relationships'),
      stat(people.filter((c) => c.faceCount).length, 'recognisable in photos')),
    h('div', { class: 'cards' },
      card('Birthdays in the next 30 days', birthdays.slice(0, 6), birthdayText,
        'No birthdays coming up.', more('birthdays', birthdays.length)),
      card('Time to get in touch', overdue.slice(0, 6), dueText,
        'Nobody is waiting. Set “Keep in touch” on a person to be reminded.', more('touch', overdue.length)),
      card('Recently in touch', recent.slice(0, 6),
        (c) => `${formatDay(isoDay(c.lastContactedAt))} · ${Math.max(0, now - isoDay(c.lastContactedAt))} days ago`,
        'Log calls and visits on a person to see them here.'),
      card('Recently added', [...people].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6),
        (c) => c.relationship || c.company || c.groups.join(', '), 'Nobody yet. Import your contacts to start.')),
  );
}

function renderSelection() {
  const count = view.selected.size;
  $('#bulk').hidden = !count;
  $('#selected-count').textContent = `${count} selected`;
  $('#merge').disabled = count < 2 || count > 20;
  const shown = visible();
  const chosen = shown.filter((c) => view.selected.has(c.id)).length;
  $('#select-all').checked = shown.length > 0 && chosen === shown.length;
  $('#select-all').indeterminate = chosen > 0 && chosen < shown.length;
}

function navButton(target, label, count) {
  const current = view.type === target.type && view.group === target.group;
  return h('li', {}, h('button', {
    type: 'button', 'aria-current': current ? 'page' : false, onclick: () => go(target),
  }, h('span', { class: 'clip' }, label), count ? h('span', { class: 'count' }, String(count)) : null));
}

function render() {
  const groups = new Map();
  for (const contact of state.contacts) {
    for (const group of contact.groups) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  if (view.type === 'group' && !groups.has(view.group)) Object.assign(view, { type: 'all', group: undefined });
  const known = new Set(state.contacts.map((c) => c.id));
  for (const id of view.selected) if (!known.has(id)) view.selected.delete(id);
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));

  $('#views').replaceChildren(...VIEWS.map((v) => navButton({ type: v.type, group: undefined }, v.title,
    v.type === 'all' ? state.contacts.length
      : v.filter && state.contacts.filter((c) => v.filter(c) && (v.badge?.(c) ?? true)).length)));
  $('#groups').replaceChildren(...names.map((g) => navButton({ type: 'group', group: g }, g, groups.get(g))));
  $('#group-names').replaceChildren(...names.map((g) => h('option', { value: g })));
  $('#person-names').replaceChildren(...state.contacts.map((c) => h('option', { value: c.name })));

  const isToday = view.type === 'today';
  $('#title').textContent = currentView().title;
  $('#today').hidden = !isToday;
  $('#sort').hidden = isToday;
  for (const id of ['#list', '#list-head', '#empty', '#more', '#bulk']) $(id).hidden = isToday;
  if (isToday) {
    $('#count').textContent = '';
    renderToday();
    return;
  }

  const shown = visible();
  $('#count').textContent = String(shown.length);
  $('#sort').disabled = Boolean(currentView().sort);
  $('#list').replaceChildren(...shown.slice(0, view.limit).map(row));
  $('#more').hidden = shown.length <= view.limit;
  $('#list-head').hidden = !shown.length;
  $('#empty').hidden = shown.length > 0;
  $('#empty').textContent = state.contacts.length
    ? 'Nobody matches.'
    : 'No people yet. Add someone, or import your contacts.';
  renderSelection();
}

/* Page */

onChange(render);

$('#open-identify').addEventListener('click', attempt(openIdentify));
$('#open-import').addEventListener('click', attempt(openImport));
$('#open-access').addEventListener('click', attempt(openAccess));
$('#add').addEventListener('click', attempt(() => openPerson(null, 'details', view.group)));
$('#search').addEventListener('input', (event) => {
  view.query = event.target.value;
  view.limit = PAGE;
  // Searching looks through everyone.
  if (view.query && view.type === 'today') view.type = 'all';
  render();
});
$('#sort').addEventListener('change', (event) => {
  view.sort = event.target.value;
  render();
});
$('#more').addEventListener('click', () => {
  view.limit += PAGE;
  render();
});
$('#select-all').addEventListener('change', (event) => {
  for (const contact of visible()) view.selected[event.target.checked ? 'add' : 'delete'](contact.id);
  render();
});
$('#clear-selection').addEventListener('click', () => {
  view.selected.clear();
  render();
});
for (const button of $$('[data-bulk]')) {
  button.addEventListener('click', attempt(async () => {
    const action = button.dataset.bulk;
    const ids = [...view.selected];
    const value = $('#bulk-group').value.trim();
    if (action.endsWith('Group') && !value) throw new Error('Enter a group name.');
    if (action === 'delete' && !confirm(`Delete ${ids.length} people, with their files? This cannot be undone.`)) return;
    await bulk(action, ids, value);
    toast('Done.');
  }));
}

$('#merge').addEventListener('click', () => {
  const chosen = state.contacts.filter((c) => view.selected.has(c.id));
  $('#merge-choices').replaceChildren(...chosen.map((c, i) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: 'keep', value: c.id, checked: i === 0 }),
    [c.name, c.emails[0]?.value, c.phones[0]?.value].filter(Boolean).join(' · '))));
  $('#merge-dialog').returnValue = '';
  $('#merge-dialog').showModal();
});
$('#merge-dialog').addEventListener('close', attempt(async (event) => {
  if (event.target.returnValue !== 'merge') return;
  const keep = $('#merge-choices input:checked').value;
  await api('/contacts/merge', { method: 'POST', body: { ids: [keep, ...[...view.selected].filter((id) => id !== keep)] } });
  view.selected.clear();
  await load();
  toast('Merged.');
}));

// The person dialog has its own, which asks before discarding changes.
for (const button of $$('dialog:not(#person) [data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

attempt(async () => {
  state.me = await api('/me');
  $('#sign-out').hidden = state.me.local;
  await load();
})();
