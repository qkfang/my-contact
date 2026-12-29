// The People tab: Today, the list and grid of people, and what can be done with several.
import { openAccess } from './access.js';
import {
  favourite, layoutOf, navButton, navItem, pickCell, pickHeader, queueSave, section, settled, setSort, sortHeader,
  sortOf,
} from './grid.js';
import { openImport } from './import.js';
import { NONE, byName, descendants, folderNodes, matchesWords, sortBy } from './organise.js';
import { closePerson, openPerson, shownPerson } from './person.js';
import { openIdentify } from './photos.js';
import { dueIn, graphOf, isoDay, nextBirthday } from './relations.js';
import { href, setParam } from './router.js';
import {
  $, api, attempt, avatar, byId, filingOptions, formatDay, h, icon, inDays, load, nameIn, state, toast, today,
} from './ui.js';

const searchText = (c) => [
  c.name, c.nickname, c.relationship, c.howWeMet, c.company, c.jobTitle, c.notes, ...c.groups, ...c.links,
  nameIn('categories', c.categoryId), nameIn('folders', c.folderId),
  ...c.emails.map((e) => e.value), ...c.addresses.map((a) => a.value),
  ...c.phones.flatMap((p) => [p.value, p.value.replace(/[^\d+]/g, '')]),
].join('\n').toLowerCase();

const SORTS = {
  name: (c) => c.name,
  recent: (c) => c.updatedAt,
  company: (c) => c.company,
  contacted: (c) => c.lastContactedAt || '0',
  favorite: (c) => (c.favorite ? '0' : '1'),
  relationship: (c) => c.relationship,
  phone: (c) => c.phones[0]?.value,
  email: (c) => c.emails[0]?.value,
  categoryId: (c) => nameIn('categories', c.categoryId),
  folderId: (c) => nameIn('folders', c.folderId),
  groups: (c) => c.groups.join(', '),
  birthday: (c) => c.birthday.slice(-5),
};

const VIEWS = {
  today: { title: 'Today', symbol: 'today' },
  all: { title: 'Everyone', symbol: 'people' },
  favorites: { title: 'Favorites', symbol: 'star', filter: (c) => c.favorite },
  birthdays: { title: 'Birthdays', symbol: 'cake', filter: (c) => c.birthday, order: (c) => nextBirthday(c, today()).days, badge: (c) => nextBirthday(c, today()).days <= 30 },
  touch: { title: 'Keep in touch', symbol: 'clock', filter: (c) => c.keepInTouchDays, order: (c) => dueIn(c, today()), badge: (c) => dueIn(c, today()) < 0 },
};

const phoneLink = (value) => h('a', { href: `tel:${value.replace(/[^\d+*#]/g, '')}` }, value);
const emailLink = (value) => h('a', { href: `mailto:${value}` }, value);
const personUrl = (params, id) => href('people', { ...Object.fromEntries(params), id });

const birthdayText = (contact) => {
  const next = nextBirthday(contact, today());
  return `${formatDay(next.date, false)} · ${inDays(next.days)}${next.age ? ` · turns ${next.age}` : ''}`;
};
const dueText = (contact) => {
  const days = dueIn(contact, today());
  return days < 0 ? `Overdue ${-days} day${days === -1 ? '' : 's'}` : `Due ${inDays(days)}`;
};

function badge(view, contact) {
  if (view === 'birthdays') {
    const soon = nextBirthday(contact, today()).days <= 7;
    return h('span', { class: `badge ${soon ? 'soon' : ''}` }, birthdayText(contact));
  }
  if (view === 'touch') {
    return h('span', { class: `badge ${dueIn(contact, today()) < 0 ? 'soon' : ''}` }, dueText(contact));
  }
  return null;
}

async function bulk(action, ids, value) {
  await api('/contacts/bulk', { method: 'POST', body: { action, ids, value } });
  await load();
}

function star(contact) {
  return h('button', {
    type: 'button', class: `icon star ${contact.favorite ? 'on' : ''}`, 'aria-pressed': String(contact.favorite),
    'aria-label': `Favorite ${contact.name}`, 'data-focus': `star-${contact.id}`,
    onclick: attempt(() => bulk(contact.favorite ? 'unfavorite' : 'favorite', [contact.id])),
  }, icon('star'));
}

const editLink = (contact, params) => h('a', {
  class: 'button icon edit', href: personUrl(params, contact.id), 'data-open': true, title: 'Edit', 'aria-label': `Edit ${contact.name}`,
}, icon('edit'));

function listRow(view, contact, params, selected) {
  const subtitle = [contact.relationship, [contact.jobTitle, contact.company].filter(Boolean).join(', '),
    nameIn('folders', contact.folderId), nameIn('categories', contact.categoryId)]
    .filter(Boolean).join(' · ');
  return h('li', { 'data-id': contact.id },
    h('input', { type: 'checkbox', name: 'ids', value: contact.id, checked: selected.has(contact.id), 'aria-label': `Select ${contact.name}` }),
    h('a', { class: 'row-link', href: personUrl(params, contact.id), 'data-open': true, 'data-drag': contact.id },
      avatar(contact),
      h('span', { class: 'lines' },
        h('strong', {}, contact.nickname ? `${contact.name} (${contact.nickname})` : contact.name),
        h('small', {}, subtitle))),
    h('span', { class: 'reach lines' },
      contact.phones[0] ? phoneLink(contact.phones[0].value) : null,
      contact.emails[0] ? emailLink(contact.emails[0].value) : null),
    h('span', { class: 'chips' }, badge(view, contact), contact.groups.slice(0, 3).map((g) => h('span', { class: 'chip' }, g))),
    view === 'touch'
      ? h('button', { type: 'button', onclick: attempt(() => openPerson(contact.id, 'activity')) }, 'Log contact')
      : null,
    star(contact),
    editLink(contact, params));
}

/* Grid */

const COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'relationship', label: 'Who they are' },
  { key: 'company', label: 'Company' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'categoryId', label: 'Category', list: 'categories', param: 'category' },
  { key: 'folderId', label: 'Folder', list: 'folders', param: 'folder' },
  { key: 'groups', label: 'Groups' },
  { key: 'birthday', label: 'Birthday' },
];

/** The view of one category or folder has no column for it, as every row would say the same. */
const columnsFor = (params) => COLUMNS.filter((c) => !(c.param && params.get(c.param)));

/** What the grid shows for a column, and what it sends to save a new value. */
const FIELDS = {
  name: { show: (c) => c.name },
  relationship: { show: (c) => c.relationship },
  company: { show: (c) => c.company },
  phone: { show: (c) => c.phones[0]?.value ?? '', send: (c, value) => ({ phones: first(c.phones, value, 'mobile') }) },
  email: { show: (c) => c.emails[0]?.value ?? '', send: (c, value) => ({ emails: first(c.emails, value, 'home') }) },
  categoryId: { show: (c) => c.categoryId ?? '' },
  folderId: { show: (c) => c.folderId ?? '' },
  groups: { show: (c) => c.groups.join(', '), send: (c, value) => ({ groups: value.split(/[,;，]/).map((g) => g.trim()).filter(Boolean) }) },
  birthday: { show: (c) => c.birthday.replace(/^--/, '') },
};

/** The list with its first value changed. A blank value removes it. */
function first(list, value, label) {
  const [head, ...rest] = list;
  return value.trim() ? [{ label: head?.label ?? label, value }, ...rest] : rest;
}

function saveRow(row, field, control) {
  const sent = control.value;
  const isFavorite = control.type === 'checkbox';
  queueSave(row, async () => {
    const contact = byId(row.dataset.id);
    if (!contact) throw new Error('That person is not there any more.');
    const changes = isFavorite ? { favorite: control.checked }
      : FIELDS[field].send?.(contact, sent) ?? { [field]: sent };
    const { interactions, files, ...summary } = await api(`/contacts/${contact.id}`, { method: 'PATCH', body: changes });
    state.contacts[state.contacts.findIndex((c) => c.id === summary.id)] = summary;
    // Shows the value as stored, unless it was edited again in the meantime.
    if (!isFavorite && control.value === sent) control.value = FIELDS[field].show(summary);
    document.dispatchEvent(new CustomEvent('counts'));
  });
}

function gridRow(contact, params, selected) {
  const input = ({ key, label, list }) => (list
    ? h('select', { 'data-field': key, 'aria-label': label },
      filingOptions(list, contact[key], list === 'folders' ? 'No folder' : 'No category'))
    : h('input', {
      'data-field': key, value: FIELDS[key].show(contact), 'aria-label': label, autocomplete: 'off',
      placeholder: key === 'birthday' ? 'MM-DD' : false,
    }));
  return h('tr', { 'data-id': contact.id },
    pickCell(contact.id, contact.name, selected),
    h('td', {}, favourite(contact.favorite, contact.name)),
    h('td', {}, h('a', {
      class: 'open-person', href: personUrl(params, contact.id), 'data-open': true, 'data-drag': contact.id,
      title: 'Open, or drag onto a folder, category or group', 'aria-label': `Open ${contact.name}`,
    }, avatar(contact))),
    columnsFor(params).map((c) => h('td', { class: `col-${c.key}` }, input(c))),
    h('td', { class: 'edit-cell' }, editLink(contact, params)));
}

function grid(people, params, selected, sort, onSort) {
  return h('div', { class: 'grid' }, h('table', {},
    h('thead', {}, h('tr', {},
      pickHeader(),
      sortHeader({ key: 'favorite', label: 'Favorite', symbol: 'star', narrow: true }, sort, onSort),
      h('th', { class: 'narrow' }, h('span', { class: 'hidden-label' }, 'Open')),
      columnsFor(params).map((c) => sortHeader(c, sort, onSort)),
      h('th', { class: 'narrow edit-cell' }, h('span', { class: 'hidden-label' }, 'Edit')))),
    h('tbody', {
      onchange: (event) => {
        const control = event.target;
        if (control.dataset?.field) saveRow(control.closest('tr'), control.dataset.field, control);
      },
    }, people.map((c) => gridRow(c, params, selected)))));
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

function todayPage() {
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
  const more = (view, count) => (count > 6
    ? h('a', { href: href('people', { view }), 'data-nav': true }, `All ${count}`)
    : null);
  const stat = (number, label) => h('span', { class: 'stat' }, h('strong', {}, String(number)), ` ${label}`);

  return h('div', { id: 'today' },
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
        (c) => c.relationship || c.company || c.groups.join(', '), 'Nobody yet. Import your contacts to start.')));
}

/* Navigation panel and actions */

const groupCounts = () => {
  const groups = new Map();
  for (const contact of state.contacts) {
    for (const group of contact.groups) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  return groups;
};

function sidebar(view, filtered, params, groups) {
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const exportLink = (file, label) => h('li', {}, h('a', { href: `/api/${file}`, download: true }, icon('download'), label));
  const folder = params.get('folder');
  const category = params.get('category');
  const count = (field, id) => state.contacts.filter((c) => (c[field] ?? NONE) === id).length;
  const filing = (name, field, id, extra) => navItem({
    url: href('people', { [name]: id }), count: count(field, id), current: params.get(name) === id, drop: `${name}:${id}`, ...extra,
  });
  const categories = [...state.setup.categories].sort(byName);
  const folders = folderNodes(state.setup.folders);
  const add = (tab, label) => navItem({ url: href('settings', { tab }), symbol: 'plus', label });
  return [
    h('ul', {}, Object.entries(VIEWS).map(([id, v]) => navItem({
      url: href('people', { view: id === 'today' ? '' : id }),
      symbol: v.symbol,
      label: v.title,
      current: !filtered && view === id,
      count: id === 'today' ? undefined
        : state.contacts.filter((c) => !v.filter || (v.filter(c) && (v.badge?.(c) ?? true))).length,
    }))),
    section('categories', 'Categories', href('settings', { tab: 'categories' }), [
      categories.map((c) => filing('category', 'categoryId', c.id, { colour: c.colour, label: c.name })),
      categories.length
        ? filing('category', 'categoryId', NONE, { symbol: 'category', label: 'No category', current: category === NONE })
        : add('categories', 'Add a category'),
    ]),
    section('folders', 'Folders', href('settings', { tab: 'folders' }), [
      filing('folder', 'folderId', NONE, { symbol: 'folder', label: 'No folder', current: folder === NONE }),
      folders.map(({ folder: f, depth }) => filing('folder', 'folderId', f.id, { symbol: 'folder', label: f.name, depth })),
      folders.length ? null : add('folders', 'Add a folder'),
    ]),
    section('groups', 'Groups', null, names.map((g) => navItem({
      url: href('people', { group: g }), symbol: 'people', label: g, count: groups.get(g), current: params.get('group') === g, drop: `group:${g}`,
    }))),
    h('ul', { class: 'sidebar-end' },
      navButton('camera', 'Who’s in a photo?', openIdentify),
      navButton('upload', 'Import contacts', openImport),
      navButton('key', 'AI agent access', openAccess),
      exportLink('export.csv', 'Export CSV'),
      exportLink('export.vcf', 'Export vCard')),
  ];
}

/** The group, folder or category that the view is limited to, if any. A folder includes those below it. */
function limitOf(params) {
  const group = params.get('group');
  if (group) return { title: group, filter: (c) => c.groups.includes(group) };
  const folder = params.get('folder');
  if (folder === NONE) return { title: 'No folder', filter: (c) => !c.folderId };
  if (folder) {
    const inside = descendants(state.setup.folders, folder);
    return { title: nameIn('folders', folder) || 'Folder', filter: (c) => inside.has(c.folderId) };
  }
  const category = params.get('category');
  if (category === NONE) return { title: 'No category', filter: (c) => !c.categoryId };
  if (category) return { title: nameIn('categories', category) || 'Category', filter: (c) => c.categoryId === category };
  return null;
}

function bulkActions(selected) {
  const groupName = h('input', { id: 'bulk-group', list: 'group-names', placeholder: 'Group name', 'aria-label': 'Group name' });
  const button = (label, run, attributes = {}) => h('button', { type: 'button', ...attributes, onclick: attempt(run) }, label);
  const apply = async (action) => {
    await settled();
    const ids = [...selected];
    const value = groupName.value.trim();
    if (action.endsWith('Group') && !value) throw new Error('Enter a group name.');
    if (action === 'delete' && !confirm(`Delete ${ids.length} people, with their files? This cannot be undone.`)) return;
    if (action === 'delete') selected.clear();
    await bulk(action, ids, value);
    toast('Done.');
  };
  // Choosing moves the ticked people at once.
  const move = (list, action, label, none) => h('select', {
    'aria-label': label,
    onchange: attempt(async (event) => {
      const { value } = event.target;
      if (!value) return;
      await settled();
      const ids = [...selected];
      selected.clear();
      await bulk(action, ids, value === NONE ? '' : value);
      toast('Moved.');
    }),
  }, h('option', { value: '' }, `${label}…`), h('option', { value: NONE }, none), filingOptions(list, null, '').slice(1));
  return [
    move('folders', 'setFolder', 'Move to folder', 'No folder'),
    move('categories', 'setCategory', 'Change category', 'No category'),
    groupName,
    button('Add to group', () => apply('addGroup')),
    button('Remove from group', () => apply('removeGroup')),
    button('Favorite', () => apply('favorite')),
    button('Unfavorite', () => apply('unfavorite')),
    button('Merge', () => mergeChosen(selected), { id: 'merge' }),
    button('Delete', () => apply('delete'), { class: 'danger', 'data-end': true }),
  ];
}

function mergeChosen(selected) {
  const chosen = state.contacts.filter((c) => selected.has(c.id));
  if (chosen.length < 2 || chosen.length > 20) throw new Error('Tick 2 to 20 people to merge.');
  $('#merge-choices').replaceChildren(...chosen.map((c, i) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: 'keep', value: c.id, checked: i === 0 }),
    [c.name, c.emails[0]?.value, c.phones[0]?.value].filter(Boolean).join(' · '))));
  const dialog = $('#merge-dialog');
  dialog.returnValue = '';
  dialog.onclose = attempt(async () => {
    if (dialog.returnValue !== 'merge') return;
    const keep = $('#merge-choices input:checked').value;
    await api('/contacts/merge', { method: 'POST', body: { ids: [keep, ...chosen.map((c) => c.id).filter((id) => id !== keep)] } });
    selected.clear();
    await load();
    toast('Merged.');
  });
  dialog.showModal();
}

export async function dropPeople(kind, value, ids) {
  const id = value === NONE ? '' : value;
  await bulk({ group: 'addGroup', folder: 'setFolder', category: 'setCategory' }[kind], ids, id);
  toast(kind === 'group' ? `Added to ${value}.` : 'Moved.');
}

let opening = null;

/** Keeps the person dialog in step with the address. */
export function showPerson(id) {
  if (!id) {
    if (shownPerson() && !opening) closePerson();
    return;
  }
  if (shownPerson() === id || opening === id) return;
  opening = id;
  openPerson(id === 'new' ? null : id)
    .catch((error) => {
      setParam('id', null);
      toast(error.message, true);
    })
    .finally(() => { opening = null; });
}

export function peoplePage(params, { selected, limit, render }) {
  const groups = groupCounts();
  const filtered = limitOf(params);
  const query = params.get('q');
  let view = params.get('view') || 'today';
  if (!Object.hasOwn(VIEWS, view)) view = 'all';
  if (filtered) view = 'filtered';
  // Searching looks through everyone.
  if (view === 'today' && query) view = 'all';

  $('#group-names').replaceChildren(...[...groups.keys()].map((g) => h('option', { value: g })));
  $('#person-names').replaceChildren(...state.contacts.map((c) => h('option', { value: c.name })));

  const current = filtered ?? VIEWS[view];
  const add = { label: 'Add person', run: () => openPerson(null) };
  const base = {
    title: current.title, search: 'Search name, phone, email, notes', add, sidebar: sidebar(view, filtered, params, groups),
    count: null, layout: null, sorts: null, bulk: null, ids: [], more: false,
  };
  if (view === 'today') return { ...base, content: todayPage() };

  // Birthdays and reminders come in their own order until a column is chosen.
  const sortKey = current.order ? `people-${view}` : 'people';
  const sort = sortOf(sortKey) ?? (current.order ? null : { key: 'name', ascending: true });
  let found = state.contacts.filter((c) => (!current.filter || Boolean(current.filter(c))) && matchesWords(searchText(c), query));
  found = sortBy(found, SORTS.name);
  if (current.order) found.sort((a, b) => current.order(a) - current.order(b));
  if (sort) found = sortBy(found, SORTS[sort.key] ?? SORTS.name, sort.ascending);

  const layout = layoutOf('people');
  const shown = found.slice(0, limit);
  const onSort = (key, ascending) => {
    setSort(sortKey, key, ascending);
    render();
  };

  let content;
  if (!found.length) {
    content = h('p', { class: 'empty' }, state.contacts.length ? 'Nobody matches.' : 'No people yet. Add someone, or import your contacts.');
  } else if (layout === 'grid') {
    content = [
      h('p', { class: 'aside' }, 'Changes are saved as you make them. Drag a picture onto a folder, category or group on the left; ticked people move together.'),
      grid(shown, params, selected, sort, onSort),
    ];
  } else {
    content = h('ul', { class: 'list' }, shown.map((c) => listRow(view, c, params, selected)));
  }

  return {
    ...base,
    count: found.length,
    search: `Search ${current.title.toLowerCase()}`,
    layout: { key: 'people', value: layout },
    sorts: layout === 'list' && !current.order
      ? { key: 'people', value: sort.key, options: [['name', 'Name'], ['recent', 'Recently updated'], ['company', 'Company'], ['contacted', 'Longest since contact']], descending: ['recent'] }
      : null,
    content,
    ids: shown.map((c) => c.id),
    more: found.length > shown.length,
    bulk: bulkActions(selected),
  };
}
