// The People tab: Today, the list and grid of people, and what can be done with several.
import { openAccess } from './access.js';
import {
  favourite, layoutOf, navButton, navItem, pickCell, pickHeader, queueSave, readyForBulk, section, setSort, sortHeader,
  sortOf,
} from './grid.js';
import { openCompare } from './compare.js';
import { openImport } from './import.js';
import { NONE, byName, descendants, folderNodes, matchesWords, sortBy } from './organise.js';
import { NAME_PARTS, nameOnly } from './names.js';
import { closePerson, mayClosePerson, openPerson, shownPerson } from './person.js';
import { openIdentify } from './photos.js';
import { lastTouch, latestMessages } from './recency.js';
import { dueIn, graphOf, isoDay, nextBirthday } from './relations.js';
import { href, setParam } from './router.js';
import {
  $, $$, api, attempt, avatar, byId, filingOptions, formatDay, formatIso, h, icon, inDays, load, loadConversations,
  nameIn, state, toast, today,
} from './ui.js';

const searchText = (c) => [
  c.name, c.firstName, c.middleName, c.lastName, c.namePrefix, c.nameSuffix,
  c.nickname, c.relationship, c.howWeMet, c.company, c.jobTitle, c.notes, ...c.groups, ...c.links,
  nameIn('categories', c.categoryId), nameIn('folders', c.folderId),
  ...c.emails.map((e) => e.value), ...c.addresses.map((a) => a.value),
  ...c.imAddresses.map((a) => a.value), ...c.relatedNames.map((r) => r.value),
  ...c.phones.flatMap((p) => [p.value, p.value.replace(/[^\d+]/g, '')]),
].join('\n').toLowerCase();

const SORTS = {
  name: (c) => c.name,
  firstName: (c) => c.firstName,
  lastName: (c) => c.lastName,
  recent: (c) => c.updatedAt,
  company: (c) => c.company,
  contacted: (c) => c.lastContactedAt || '0',
  favorite: (c) => (c.favorite ? '0' : '1'),
  phone: (c) => c.phones[0]?.value,
  email: (c) => c.emails[0]?.value,
  categoryId: (c) => nameIn('categories', c.categoryId),
  folderId: (c) => nameIn('folders', c.folderId),
  groups: (c) => c.groups.join(', '),
};

const VIEWS = {
  today: { title: 'Today', symbol: 'today' },
  all: { title: 'Everyone', symbol: 'people' },
  favorites: { title: 'Favorites', symbol: 'star', filter: (c) => c.favorite },
  birthdays: { title: 'Birthdays', symbol: 'cake', filter: (c) => c.birthday, order: (c) => nextBirthday(c, today()).days, badge: (c) => nextBirthday(c, today()).days <= 30 },
  touch: { title: 'Keep in touch', symbol: 'clock', filter: (c) => c.keepInTouchDays, order: (c) => dueIn(c, today()), badge: (c) => dueIn(c, today()) < 0 },
  trash: { title: 'Trash', symbol: 'trash' },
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

/** What was ticked is unticked once changed, so that the next change takes only what is ticked for it. */
async function bulk(action, ids, value, ticked) {
  const result = await api('/contacts/bulk', { method: 'POST', body: { action, ids, value } });
  ticked?.clear();
  await load();
  return result;
}

/** Says how many changed and how many did not. */
const report = ({ changed, unchanged }, done = 'changed') => toast(`${changed} ${done}, ${unchanged} not ${done}.`);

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

const reviewMark = (contact) => (contact.review
  ? h('span', { class: 'review-mark', role: 'img', title: 'Needs review', 'aria-label': 'Needs review' }, icon('review'))
  : null);

const CHANNEL_NAMES = { sms: 'SMS', call: 'Call', email: 'Email', chat: 'Chat', '': 'Logged activity' };
// Worked out once for each set of conversations that is read.
const latestByContact = new WeakMap();

/** Floats on the picture of someone who was in touch within the last year. */
function touchMark(contact) {
  const { conversations } = state;
  if (!latestByContact.has(conversations)) latestByContact.set(conversations, latestMessages(conversations));
  const last = lastTouch(contact, latestByContact.get(conversations).get(contact.id), today());
  if (!last?.period) return null;
  const text = `In touch in the last ${last.period.label}\n${CHANNEL_NAMES[last.channel]} on ${formatDay(last.day)}`;
  return h('span', { class: 'touch-mark', 'data-period': last.period.short, role: 'img', title: text, 'aria-label': text },
    last.period.short);
}

function listRow(view, contact, params, selected) {
  const subtitle = [contact.relationship, [contact.jobTitle, contact.company].filter(Boolean).join(', '),
    nameIn('folders', contact.folderId), nameIn('categories', contact.categoryId)]
    .filter(Boolean).join(' · ');
  return h('li', { 'data-id': contact.id, 'data-drag': contact.id, draggable: 'true', class: contact.archived ? 'archived' : false },
    h('input', { type: 'checkbox', name: 'ids', value: contact.id, checked: selected.has(contact.id), 'aria-label': `Select ${contact.name}` }),
    h('a', { class: 'row-link', href: personUrl(params, contact.id), 'data-open': true },
      h('span', { class: 'open-cell' }, avatar(contact), reviewMark(contact), touchMark(contact)),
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
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'categoryId', label: 'Category', list: 'categories', param: 'category' },
  { key: 'folderId', label: 'Folder', list: 'folders', param: 'folder' },
  { key: 'groups', label: 'Groups' },
];

/** The view of one category or folder has no column for it, as every row would say the same. */
const columnsFor = (params) => COLUMNS.filter((c) => !(c.param && params.get(c.param)));

/** What the grid shows for a column, and what it sends to save a new value. */
const FIELDS = {
  firstName: { show: (c) => c.firstName },
  lastName: { show: (c) => c.lastName },
  phone: { show: (c) => c.phones[0]?.value ?? '', send: (c, value) => ({ phones: first(c.phones, value, 'mobile') }) },
  email: { show: (c) => c.emails[0]?.value ?? '', send: (c, value) => ({ emails: first(c.emails, value, 'home') }) },
  categoryId: { show: (c) => c.categoryId ?? '' },
  folderId: { show: (c) => c.folderId ?? '' },
  groups: { show: (c) => c.groups.join(', '), send: (c, value) => ({ groups: value.split(/[,;，]/).map((g) => g.trim()).filter(Boolean) }) },
};

/** The list with its first value changed. A blank value removes it. */
function first(list, value, label) {
  const [head, ...rest] = list;
  return value.trim() ? [{ ...head, label: head?.label ?? label, value }, ...rest] : rest;
}

function saveRow(row, control) {
  control.dataset.unsaved = '';
  queueSave(row, async () => {
    // A value that was rejected is sent again with the next one, so the row stays red until it is right.
    const sent = $$('[data-unsaved]', row).map((c) => [c, c.type === 'checkbox' ? c.checked : c.value]);
    if (!sent.length) return;
    const contact = byId(row.dataset.id);
    if (!contact) throw new Error('That person is not there any more.');
    const changes = Object.assign({ version: row.dataset.version }, ...sent.map(([c, value]) => {
      const { field } = c.dataset;
      return FIELDS[field]?.send?.(contact, value) ?? { [field]: value };
    }));
    let saved;
    try {
      saved = await api(`/contacts/${contact.id}`, { method: 'PATCH', body: changes });
    } catch (error) {
      // The row keeps what was typed. The next time the view is drawn it has the newer version.
      if (error.status === 409) state.contacts = await api('/contacts');
      throw error;
    }
    const { interactions, files, ...summary } = saved;
    state.contacts[state.contacts.findIndex((c) => c.id === summary.id)] = summary;
    for (const each of [row, ...$$(`#content tr[data-id="${summary.id}"]`)]) each.dataset.version = summary.updatedAt;
    $('.name-only', row).hidden = !nameOnly(summary);
    // A new number or address may be that of a conversation. The grid is not drawn again, only the flag.
    if (sent.some(([c]) => ['phone', 'email'].includes(c.dataset.field))) {
      await loadConversations();
      $('.touch-mark', row)?.remove();
      const mark = touchMark(summary);
      if (mark) $('.open-cell', row).append(mark);
    }
    for (const [c, value] of sent) {
      // Shows the value as stored, unless it was edited again in the meantime.
      if ((c.type === 'checkbox' ? c.checked : c.value) !== value) continue;
      delete c.dataset.unsaved;
      if (c.type !== 'checkbox') c.value = FIELDS[c.dataset.field].show(summary);
    }
    // Nobody is left without a name, so clearing the parts can fill them in again.
    for (const key of NAME_PARTS) {
      const control = $(`[data-field="${key}"]:not([data-unsaved])`, row);
      if (control) control.value = FIELDS[key].show(summary);
    }
    document.dispatchEvent(new CustomEvent('counts'));
  });
}

function gridRow(contact, params, selected) {
  const input = ({ key, label, list }) => (list
    ? h('select', { 'data-field': key, 'aria-label': label },
      filingOptions(list, contact[key], list === 'folders' ? 'No folder' : 'No category'))
    : h('input', {
      'data-field': key, value: FIELDS[key].show(contact), 'aria-label': label, autocomplete: 'off',
    }));
  return h('tr', {
    'data-id': contact.id, 'data-version': contact.updatedAt, 'data-drag': contact.id, draggable: 'true',
    class: contact.archived ? 'archived' : false,
  },
    pickCell(contact.id, contact.name, selected),
    h('td', {}, favourite(contact.favorite, contact.name)),
    h('td', { class: 'edit-cell' }, editLink(contact, params)),
    h('td', {}, h('span', { class: 'open-cell' },
      h('a', {
        class: 'open-person', href: personUrl(params, contact.id), 'data-open': true, 'data-drag': contact.id,
        title: 'Open, or drag onto a folder, category or group', 'aria-label': `Open ${contact.name}`,
      }, avatar(contact)),
      reviewMark(contact),
      h('span', {
        class: 'name-only', role: 'img', title: 'Name only: no other details', 'aria-label': 'Name only',
        hidden: !nameOnly(contact),
      }, icon('name-only')),
      touchMark(contact))),
    columnsFor(params).map((c) => h('td', { class: `col-${c.key}` }, input(c))));
}

function grid(people, params, selected, sort, onSort) {
  return h('div', { class: 'grid' }, h('table', {},
    h('thead', {}, h('tr', {},
      pickHeader(),
      sortHeader({ key: 'favorite', label: 'Favorite', symbol: 'star', narrow: true }, sort, onSort),
      h('th', { class: 'narrow edit-cell' }, h('span', { class: 'hidden-label' }, 'Edit')),
      h('th', { class: 'narrow' }, h('span', { class: 'hidden-label' }, 'Open')),
      columnsFor(params).map((c) => sortHeader(c, sort, onSort)))),
    h('tbody', {
      onchange: (event) => {
        const control = event.target;
        if (control.dataset?.field) saveRow(control.closest('tr'), control);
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

/** Each group with how many are in it. Letter case does not make another group. */
const groupCounts = () => {
  const groups = new Map();
  for (const contact of state.contacts) {
    for (const group of contact.groups) {
      const found = groups.get(group.toLowerCase()) ?? [group, 0];
      groups.set(group.toLowerCase(), [found[0], found[1] + 1]);
    }
  }
  return new Map(groups.values());
};

const sameGroup = (a, b) => a?.toLowerCase() === b?.toLowerCase();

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
      count: id === 'today' ? undefined : id === 'trash' ? state.trash.length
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
      url: href('people', { group: g }), symbol: 'people', label: g, count: groups.get(g), current: sameGroup(params.get('group'), g), drop: `group:${g}`,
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
  if (group) return { title: group, filter: (c) => c.groups.some((g) => sameGroup(g, group)) };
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

const button = (label, run, attributes = {}) => h('button', { type: 'button', ...attributes, onclick: attempt(run) }, label);

/** Runs one action on everyone ticked, once their rows are saved. */
async function applyTo(selected, action, value, done) {
  await readyForBulk();
  report(await bulk(action, [...selected], value, selected), done);
}

/** A yes/no attribute: its icon, with the choices shown while it is pointed at or focused. */
function flag(selected, symbol, label, choices) {
  return h('span', { class: 'flag' },
    // Safari does not focus a clicked button by itself.
    h('button', { type: 'button', class: 'icon', 'aria-label': label, onclick: (event) => event.currentTarget.focus() }, icon(symbol)),
    h('span', { class: 'flag-options', role: 'group', 'aria-label': label },
      choices.map(([text, action]) => button(text, () => applyTo(selected, action)))));
}

function bulkActions(selected) {
  // Blank keeps what a person has. The two are applied together.
  const choice = (list, label, keep, none) => h('select', { 'aria-label': label },
    h('option', { value: '' }, keep), h('option', { value: NONE }, none), filingOptions(list, null, '').slice(1));
  const folder = choice('folders', 'Move to folder', 'Keep folder', 'No folder');
  const category = choice('categories', 'Change category', 'Keep category', 'No category');
  const file = async () => {
    const value = Object.fromEntries([['folderId', folder.value], ['categoryId', category.value]]
      .filter(([, chosen]) => chosen).map(([field, chosen]) => [field, chosen === NONE ? null : chosen]));
    if (!Object.keys(value).length) throw new Error('Choose a folder or a category.');
    await applyTo(selected, 'file', value);
  };
  const groups = h('input', {
    id: 'bulk-group', list: 'group-names', placeholder: 'Groups', 'aria-label': 'Groups', autocomplete: 'off',
    onkeydown: (event) => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      attempt(tag)('addGroup');
    },
  });
  const tag = async (action) => {
    const value = groups.value.trim();
    if (!value) throw new Error('Enter a group name.');
    await applyTo(selected, action, value);
  };
  return [
    folder,
    category,
    button('Apply', file, { class: 'primary' }),
    h('span', { class: 'bulk-groups' }, groups,
      button('Add group', () => tag('addGroup')),
      button('Remove group', () => tag('removeGroup'))),
    flag(selected, 'star', 'Favorite', [['Add favorite', 'favorite'], ['Remove favorite', 'unfavorite']]),
    flag(selected, 'review', 'Review', [['Add review', 'review'], ['Remove review', 'unreview']]),
    button('Duplicate', () => applyTo(selected, 'duplicate', undefined, 'copied')),
    button('Compare', async () => {
      if (selected.size !== 2) throw new Error('Tick two people to compare.');
      await readyForBulk();
      // In the order they are listed.
      const listed = $$('#content input[name="ids"]').map((box) => box.value).filter((id) => selected.has(id));
      await openCompare(...new Set([...listed, ...selected]));
    }),
    button('Merge', () => mergeChosen(selected), { id: 'merge' }),
    button('Delete', async () => {
      await readyForBulk();
      const ids = [...selected];
      if (!confirm(`Move ${ids.length} ${ids.length === 1 ? 'person' : 'people'} to Trash?`)) return;
      selected.clear();
      report(await bulk('delete', ids), 'moved to Trash');
    }, { class: 'danger', 'data-end': true }),
  ];
}

const trashActions = (selected) => [
  button('Restore', async () => {
    const ids = [...selected];
    selected.clear();
    report(await bulk('restore', ids), 'restored');
  }),
  button('Delete permanently', async () => {
    const ids = [...selected];
    const who = `${ids.length} ${ids.length === 1 ? 'person' : 'people'}`;
    if (!confirm(`Permanently delete ${who}, with their files? This cannot be undone.`)) return;
    selected.clear();
    report(await bulk('purge', ids), 'deleted');
  }, { class: 'danger', 'data-end': true }),
];

async function mergeChosen(selected) {
  await readyForBulk();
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
    const merged = await api('/contacts/merge', { method: 'POST', body: { ids: [keep, ...chosen.map((c) => c.id).filter((id) => id !== keep)] } });
    selected.clear();
    await load();
    toast(`Merged into ${merged.name}. ${chosen.length - 1} moved to Trash.`);
  });
  dialog.showModal();
}

export async function dropPeople(kind, value, ids, ticked) {
  const id = value === NONE ? '' : value;
  const action = { group: 'addGroup', folder: 'setFolder', category: 'setCategory' }[kind];
  report(await bulk(action, ids, kind === 'group' ? [id] : id, ticked));
}

let opening = null;

/** Keeps the person dialog in step with the address. */
export function showPerson(id) {
  if (!id) {
    if (shownPerson() && !opening) {
      // The browser's Back button must not lose changes without asking.
      if (mayClosePerson()) closePerson();
      else setParam('id', shownPerson());
    }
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

function trashRow(contact, selected) {
  return h('li', { 'data-id': contact.id },
    h('input', { type: 'checkbox', name: 'ids', value: contact.id, checked: selected.has(contact.id), 'aria-label': `Select ${contact.name}` }),
    h('span', { class: 'row-link' },
      avatar(contact),
      h('span', { class: 'lines' },
        h('strong', {}, contact.name),
        h('small', {}, [`Deleted ${formatIso(contact.trashedAt)}`, contact.emails[0]?.value, contact.phones[0]?.value]
          .filter(Boolean).join(' · ')))));
}

function trashPage(query, selected, limit) {
  const found = state.trash.filter((c) => matchesWords(searchText(c), query));
  const shown = found.slice(0, limit);
  return {
    count: found.length,
    search: 'Search trash',
    add: null,
    content: found.length
      ? h('ul', { class: 'list' }, shown.map((c) => trashRow(c, selected)))
      : h('p', { class: 'empty' }, state.trash.length ? 'Nobody matches.' : 'Trash is empty.'),
    more: found.length > shown.length,
    bulk: trashActions(selected),
  };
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
    count: null, layout: null, sorts: null, bulk: null, more: false,
  };
  if (view === 'today') return { ...base, content: todayPage() };
  if (view === 'trash') return { ...base, ...trashPage(query, selected, limit) };

  // Birthdays and reminders come in their own order until a column is chosen.
  const sortKey = current.order ? `people-${view}` : 'people';
  // A remembered sort on a column that has since been removed is ignored.
  const saved = sortOf(sortKey);
  const sort = SORTS[saved?.key] ? saved : (current.order ? null : { key: 'name', ascending: true });
  let found = state.contacts.filter((c) => (!current.filter || Boolean(current.filter(c))) && matchesWords(searchText(c), query));
  found = sortBy(found, SORTS.name);
  if (current.order) found.sort((a, b) => current.order(a) - current.order(b));
  if (sort) found = sortBy(found, SORTS[sort.key], sort.ascending);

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
      h('p', { class: 'aside' }, 'Changes are saved as you make them. Drag a row onto a folder, category or group on the left; ticked people move together. Shift-click or Ctrl-click rows to select several.'),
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
      ? { key: 'people', value: sort.key, options: [['name', 'Name'], ['lastName', 'Last name'], ['recent', 'Recently updated'], ['company', 'Company'], ['contacted', 'Longest since contact']], descending: ['recent'] }
      : null,
    content,
    more: found.length > shown.length,
    bulk: bulkActions(selected),
  };
}
