const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Builds an element. Text is always added as text, never as HTML. */
function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'class') element.className = value;
    else if (value !== false && value !== null && value !== undefined) element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

const PAGE = 200;
const state = { contacts: [], view: { type: 'all' }, query: '', sort: 'name', selected: new Set(), limit: PAGE, person: null };

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'x-requested-with': 'my-contact' };
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, { method, headers, body, redirect: 'manual' });
  // The sign-in ran out. Loading the page again starts a new one.
  if (response.type === 'opaqueredirect' || response.status === 401) {
    location.reload();
    throw new Error('Signing in again…');
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw new Error(data?.error ?? `The request failed (${response.status}).`);
  return data;
}

let toastTimer;
function toast(message, bad = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = bad ? 'bad' : '';
  element.hidden = false;
  // A dialog covers the page, so the message has to be inside it.
  ($$('dialog[open]').at(-1) ?? document.body).append(element);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 5000);
}

const attempt = (work) => async (...args) => {
  try {
    await work(...args);
  } catch (error) {
    toast(error.message, true);
  }
};

/* Dates */

const dayNumber = (year, month, day) => Date.UTC(year, month - 1, day) / 86400000;
const today = () => {
  const now = new Date();
  return dayNumber(now.getFullYear(), now.getMonth() + 1, now.getDate());
};
const isoToday = () => new Date(today() * 86400000).toISOString().slice(0, 10);
const isoDay = (iso) => dayNumber(...iso.slice(0, 10).split('-').map(Number));
const formatDay = (day, withYear = true) => new Date(day * 86400000).toLocaleDateString(undefined, {
  timeZone: 'UTC', day: 'numeric', month: 'short', ...(withYear && { year: 'numeric' }),
});
const inDays = (days) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

function nextBirthday(contact) {
  if (!contact.birthday) return null;
  const month = Number(contact.birthday.slice(-5, -3));
  const day = Number(contact.birthday.slice(-2));
  const born = contact.birthday.startsWith('-') ? null : Number(contact.birthday.slice(0, 4));
  let year = new Date().getFullYear();
  if (dayNumber(year, month, day) < today()) year++;
  return { date: dayNumber(year, month, day), days: dayNumber(year, month, day) - today(), age: born && year - born };
}

/** Negative days means overdue. */
function dueIn(contact) {
  if (!contact.keepInTouchDays) return null;
  return isoDay(contact.lastContactedAt || contact.createdAt) + contact.keepInTouchDays - today();
}

/* List */

const VIEWS = [
  { type: 'all', title: 'Everyone' },
  { type: 'favorites', title: 'Favorites', filter: (c) => c.favorite },
  { type: 'birthdays', title: 'Birthdays', filter: (c) => c.birthday, sort: (c) => nextBirthday(c).days, badge: (c) => nextBirthday(c).days <= 30 },
  { type: 'touch', title: 'Keep in touch', filter: (c) => c.keepInTouchDays, sort: dueIn, badge: (c) => dueIn(c) < 0 },
];

const currentView = () => (state.view.type === 'group'
  ? { type: 'group', title: state.view.group, filter: (c) => c.groups.includes(state.view.group) }
  : VIEWS.find((v) => v.type === state.view.type));

const searchText = (c) => [
  c.name, c.nickname, c.relationship, c.company, c.jobTitle, c.notes, ...c.groups, ...c.links,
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
  const view = currentView();
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.contacts
    .filter((c) => (!view.filter || Boolean(view.filter(c))) && words.every((w) => searchText(c).includes(w)))
    .sort(view.sort ? (a, b) => view.sort(a) - view.sort(b) || byName(a, b) : SORTS[state.sort]);
}

function avatar(contact, extra = '') {
  const initials = contact.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
  const hue = [...contact.name].reduce((sum, c) => sum + c.codePointAt(0), 0) % 8;
  return h('span', { class: `avatar hue-${hue} ${extra}` },
    contact.photoVersion
      ? h('img', { src: `/api/contacts/${contact.id}/photo?v=${contact.photoVersion}`, alt: '', loading: 'lazy' })
      : initials);
}

const phoneLink = (value) => h('a', { href: `tel:${value.replace(/[^\d+*#]/g, '')}` }, value);
const emailLink = (value) => h('a', { href: `mailto:${value}` }, value);

function badge(contact) {
  if (state.view.type === 'birthdays') {
    const next = nextBirthday(contact);
    return h('span', { class: `badge ${next.days <= 7 ? 'soon' : ''}` },
      `${formatDay(next.date, false)} · ${inDays(next.days)}${next.age ? ` · turns ${next.age}` : ''}`);
  }
  if (state.view.type === 'touch') {
    const days = dueIn(contact);
    return h('span', { class: `badge ${days < 0 ? 'soon' : ''}` },
      days < 0 ? `Overdue ${-days} day${days === -1 ? '' : 's'}` : `Due ${inDays(days)}`);
  }
  return null;
}

function row(contact) {
  const checkbox = h('input', {
    type: 'checkbox', 'aria-label': `Select ${contact.name}`, checked: state.selected.has(contact.id),
    onchange: (event) => {
      state.selected[event.target.checked ? 'add' : 'delete'](contact.id);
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
    state.view.type === 'touch'
      ? h('button', { type: 'button', onclick: attempt(() => openPerson(contact.id, 'activity')) }, 'Log contact')
      : null,
    h('button', {
      type: 'button', class: `icon star ${contact.favorite ? 'on' : ''}`, 'aria-pressed': String(contact.favorite),
      'aria-label': `Favorite ${contact.name}`,
      onclick: attempt(() => bulk(contact.favorite ? 'unfavorite' : 'favorite', [contact.id])),
    }, contact.favorite ? '★' : '☆'));
}

function renderSelection() {
  const count = state.selected.size;
  $('#bulk').hidden = !count;
  $('#selected-count').textContent = `${count} selected`;
  $('#merge').disabled = count < 2 || count > 20;
  const shown = visible();
  const chosen = shown.filter((c) => state.selected.has(c.id)).length;
  $('#select-all').checked = shown.length > 0 && chosen === shown.length;
  $('#select-all').indeterminate = chosen > 0 && chosen < shown.length;
}

function navButton(view, label, count) {
  const current = state.view.type === view.type && state.view.group === view.group;
  return h('li', {}, h('button', {
    type: 'button', 'aria-current': current ? 'page' : false,
    onclick: () => {
      state.view = view;
      state.selected.clear();
      state.limit = PAGE;
      render();
    },
  }, h('span', { class: 'clip' }, label), count ? h('span', { class: 'count' }, String(count)) : null));
}

function render() {
  const groups = new Map();
  for (const contact of state.contacts) {
    for (const group of contact.groups) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  if (state.view.type === 'group' && !groups.has(state.view.group)) state.view = { type: 'all' };
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));

  $('#views').replaceChildren(...VIEWS.map((view) => navButton({ type: view.type }, view.title,
    view.type === 'all' ? state.contacts.length
      : view.filter && state.contacts.filter((c) => view.filter(c) && (view.badge?.(c) ?? true)).length)));
  $('#groups').replaceChildren(...names.map((g) => navButton({ type: 'group', group: g }, g, groups.get(g))));
  $('#group-names').replaceChildren(...names.map((g) => h('option', { value: g })));

  const shown = visible();
  $('#title').textContent = currentView().title;
  $('#count').textContent = String(shown.length);
  $('#sort').disabled = Boolean(currentView().sort);
  $('#list').replaceChildren(...shown.slice(0, state.limit).map(row));
  $('#more').hidden = shown.length <= state.limit;
  $('#list-head').hidden = !shown.length;
  $('#empty').hidden = shown.length > 0;
  $('#empty').textContent = state.contacts.length
    ? 'Nobody matches.'
    : 'No people yet. Add someone, or import your contacts.';
  renderSelection();
}

async function load() {
  state.contacts = await api('/contacts');
  const known = new Set(state.contacts.map((c) => c.id));
  for (const id of state.selected) if (!known.has(id)) state.selected.delete(id);
  render();
}

async function bulk(action, ids, value) {
  await api('/contacts/bulk', { method: 'POST', body: { action, ids, value } });
  await load();
}

/* Person */

const dialog = $('#person');
const form = $('#details');
let dirty = false;

const ROWS = {
  phones: { type: 'tel', placeholder: 'Phone number', label: 'mobile' },
  emails: { type: 'email', placeholder: 'Email address', label: 'home' },
  addresses: { type: 'text', placeholder: 'Street, city, postcode', label: 'home' },
};

function addRow(field, item = { label: ROWS[field].label, value: '' }) {
  const element = h('div', { class: 'row' },
    h('input', { class: 'label', list: 'labels', value: item.label, placeholder: 'Label', 'aria-label': 'Label', maxlength: 40 }),
    h('input', { class: 'value', type: ROWS[field].type, value: item.value, placeholder: ROWS[field].placeholder, 'aria-label': ROWS[field].placeholder }),
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Remove', onclick: () => { element.remove(); dirty = true; } }, '✕'));
  $(`[data-rows="${field}"]`).append(element);
  return element;
}

function showTab(name) {
  for (const tab of $$('[role="tab"]', dialog)) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  for (const panel of $$('[data-panel]', dialog)) panel.hidden = panel.dataset.panel !== name;
}

function renderHeader() {
  const person = state.person;
  $('#person-name').textContent = person?.name ?? 'New person';
  const holder = $('#person-avatar span');
  holder.replaceChildren(avatar(person ?? { name: '+' }, 'large'));
  $('#photo-input').disabled = !person;

  const links = [];
  if (person) {
    if (person.phones[0]) {
      links.push(h('a', { href: `tel:${person.phones[0].value.replace(/[^\d+*#]/g, '')}` }, 'Call'),
        h('a', { href: `sms:${person.phones[0].value.replace(/[^\d+]/g, '')}` }, 'Message'));
    }
    if (person.emails[0]) links.push(h('a', { href: `mailto:${person.emails[0].value}` }, 'Email'));
    for (const link of person.links.slice(0, 4)) {
      const url = /^https?:\/\//i.test(link) ? link : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(link) ? `https://${link}` : null;
      if (url && URL.canParse(url)) {
        links.push(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, new URL(url).hostname.replace(/^www\./, '')));
      }
    }
    if (person.photoVersion) {
      links.push(h('button', {
        type: 'button', class: 'link',
        onclick: attempt(async () => saved(await api(`/contacts/${person.id}/photo`, { method: 'DELETE' }))),
      }, 'Remove photo'));
    }
    links.push(h('small', {}, person.lastContactedAt
      ? `Last contact ${formatDay(isoDay(person.lastContactedAt))}`
      : 'No contact logged'));
  }
  $('#person-actions').replaceChildren(...links);
}

function fillForm() {
  const person = state.person;
  form.reset();
  for (const field of Object.keys(ROWS)) {
    $(`[data-rows="${field}"]`).replaceChildren();
    for (const item of person?.[field] ?? []) addRow(field, item);
  }
  if (!person) {
    addRow('phones');
    addRow('emails');
    if (state.view.type === 'group') form.elements.groups.value = state.view.group;
  } else {
    for (const name of ['name', 'nickname', 'relationship', 'company', 'jobTitle', 'notes']) {
      form.elements[name].value = person[name] ?? '';
    }
    form.elements.birthday.value = person.birthday.replace(/^--/, '');
    form.elements.groups.value = person.groups.join(', ');
    form.elements.links.value = person.links.join('\n');
    form.elements.favorite.checked = person.favorite;
    const days = person.keepInTouchDays;
    if (days && !$(`option[value="${days}"]`, form.elements.keepInTouchDays)) {
      form.elements.keepInTouchDays.append(h('option', { value: days }, `Every ${days} days`));
    }
    form.elements.keepInTouchDays.value = days ?? '';
  }
  $('#delete').hidden = !person;
  dirty = false;
}

function renderExtras() {
  const person = state.person;
  for (const tab of $$('[role="tab"]:not([data-tab="details"])', dialog)) tab.disabled = !person;
  $('[data-tab="files"]').textContent = person?.files.length ? `Files (${person.files.length})` : 'Files';

  $('#timeline').replaceChildren(...(person?.interactions ?? []).map((entry) => h('li', {},
    h('div', { class: 'lines' },
      h('strong', {}, `${$(`#interaction option[value="${entry.type}"]`).textContent} · ${formatDay(isoDay(entry.date))}`),
      h('p', {}, entry.note)),
    h('button', {
      type: 'button', class: 'icon', 'aria-label': 'Delete entry',
      onclick: attempt(async () => {
        if (!confirm('Delete this entry?')) return;
        saved(await api(`/contacts/${person.id}/interactions/${entry.id}`, { method: 'DELETE' }));
      }),
    }, '✕'))));
  if (person && !person.interactions.length) $('#timeline').append(h('li', { class: 'empty' }, 'Nothing logged yet.'));

  $('#files').replaceChildren(...(person?.files ?? []).map((file) => h('li', {},
    h('div', { class: 'lines' },
      h('a', { href: `/api/contacts/${person.id}/files/${file.id}`, download: file.name }, file.name),
      h('small', {}, `${size(file.size)} · ${formatDay(isoDay(file.uploadedAt))}`)),
    h('button', {
      type: 'button', class: 'icon', 'aria-label': `Delete ${file.name}`,
      onclick: attempt(async () => {
        if (!confirm(`Delete ${file.name}?`)) return;
        saved(await api(`/contacts/${person.id}/files/${file.id}`, { method: 'DELETE' }));
      }),
    }, '✕'))));
}

const size = (bytes) => (bytes < 1024 ? `${bytes} B`
  : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Takes in what the server now holds, without touching what is being typed in the form. */
function saved(person) {
  const { interactions, files, ...summary } = person;
  const index = state.contacts.findIndex((c) => c.id === person.id);
  if (index < 0) state.contacts.push(summary);
  else state.contacts[index] = summary;
  state.person = person;
  renderHeader();
  renderExtras();
  render();
}

async function openPerson(id, tab = 'details') {
  state.person = id ? await api(`/contacts/${id}`) : null;
  renderHeader();
  fillForm();
  renderExtras();
  $('#interaction').reset();
  $('#interaction').elements.date.value = isoToday();
  showTab(tab);
  dialog.showModal();
  if (!id) form.elements.name.focus();
}

const readForm = () => {
  const value = (name) => form.elements[name].value;
  const rows = (field) => $$(`[data-rows="${field}"] .row`)
    .map((r) => ({ label: $('.label', r).value, value: $('.value', r).value }))
    .filter((item) => item.value.trim());
  return {
    name: value('name'),
    nickname: value('nickname'),
    relationship: value('relationship'),
    groups: value('groups').split(/[,;，]/).map((g) => g.trim()).filter(Boolean),
    company: value('company'),
    jobTitle: value('jobTitle'),
    birthday: value('birthday'),
    keepInTouchDays: Number(value('keepInTouchDays')) || null,
    phones: rows('phones'),
    emails: rows('emails'),
    addresses: rows('addresses'),
    links: value('links').split('\n').map((l) => l.trim()).filter(Boolean),
    notes: value('notes'),
    favorite: form.elements.favorite.checked,
  };
};

form.addEventListener('input', () => { dirty = true; });
form.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const button = $('[type="submit"]', form);
  button.disabled = true;
  try {
    const person = await api(state.person ? `/contacts/${state.person.id}` : '/contacts', {
      method: state.person ? 'PUT' : 'POST', body: readForm(),
    });
    saved(person);
    fillForm();
    toast('Saved.');
  } finally {
    button.disabled = false;
  }
}));
for (const button of $$('[data-add]')) {
  button.addEventListener('click', () => $('.value', addRow(button.dataset.add)).focus());
}
for (const tab of $$('[role="tab"]')) tab.addEventListener('click', () => showTab(tab.dataset.tab));

$('#delete').addEventListener('click', attempt(async () => {
  if (!confirm(`Delete ${state.person.name}, with their files and activity? This cannot be undone.`)) return;
  await api(`/contacts/${state.person.id}`, { method: 'DELETE' });
  dirty = false;
  dialog.close();
  await load();
}));

$('#interaction').addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const { date, type, note } = event.target.elements;
  saved(await api(`/contacts/${state.person.id}/interactions`, {
    method: 'POST', body: { date: date.value, type: type.value, note: note.value },
  }));
  note.value = '';
}));

const upload = attempt(async (list) => {
  if (!state.person || !list.length) return;
  const tooBig = [...list].find((file) => file.size > 25 * 1024 * 1024);
  if (tooBig) throw new Error(`${tooBig.name} is larger than 25 MB.`);
  const id = state.person.id;
  toast('Uploading…');
  // One at a time, so that any number of files stays within the limit for a request.
  for (const file of list) {
    const body = new FormData();
    body.append('files', file);
    const person = await api(`/contacts/${id}/files`, { method: 'POST', body });
    if (state.person?.id === id) saved(person);
  }
  toast('Uploaded.');
});
$('#file-input').addEventListener('change', async (event) => {
  await upload([...event.target.files]);
  event.target.value = '';
});
const drop = $('#drop');
for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (event) => { event.preventDefault(); drop.classList.add('over'); });
}
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('over');
  upload([...event.dataTransfer.files]);
});

/** Phone photos are large, and an avatar only needs to be small. */
async function shrink(file) {
  const image = await createImageBitmap(file).catch(() => { throw new Error('That picture cannot be read.'); });
  const scale = Math.min(1, 512 / Math.max(image.width, image.height));
  const canvas = h('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
}
$('#photo-input').addEventListener('change', attempt(async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const body = new FormData();
  body.append('photo', await shrink(file), 'photo.jpg');
  saved(await api(`/contacts/${state.person.id}/photo`, { method: 'PUT', body }));
}));

/* Import */

const importDialog = $('#import');
const importForm = $('#import-form');
const importButton = $('[type="submit"]', importForm);
let previewNumber = 0;

const preview = attempt(async () => {
  const number = ++previewNumber;
  importButton.disabled = true;
  $('#import-preview').replaceChildren();
  $('#import-summary').textContent = '';
  if (!importForm.elements.file.files.length) return;
  $('#import-summary').textContent = 'Reading…';
  let result;
  try {
    result = await api('/import/preview', { method: 'POST', body: new FormData(importForm) });
  } catch (error) {
    if (number === previewNumber) $('#import-summary').textContent = '';
    throw error;
  }
  if (number !== previewNumber) return;

  const already = result.duplicates
    ? ` ${result.duplicates} already here or repeated in the file.`
    : '';
  $('#import-summary').textContent = `${result.total} contacts found.${already}`
    + (result.unreadable ? ` ${result.unreadable} without a name are left out.` : '');
  $('#import-preview').replaceChildren(
    h('thead', {}, h('tr', {}, ['Name', 'Phone', 'Email', 'Groups', ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, result.contacts.map((c) => h('tr', { class: c.duplicateOf ? 'duplicate' : '' },
      [c.name, c.phone, c.email, c.groups.join(', '), c.duplicateOf ? `Matches ${c.duplicateOf}` : ''].map((t) => h('td', {}, t))))));
  importButton.disabled = !result.total;
});
importForm.addEventListener('change', preview);
importForm.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  importButton.disabled = true;
  $('#import-summary').textContent = 'Importing…';
  try {
    const result = await api('/import', { method: 'POST', body: new FormData(importForm) });
    importDialog.close();
    toast(`Added ${result.created}, updated ${result.updated}, skipped ${result.skipped}.`);
  } finally {
    await load();
    if (importDialog.open) await preview();
  }
}));
$('#open-import').addEventListener('click', () => {
  importForm.reset();
  preview();
  importDialog.showModal();
});

/* Page */

function close(target) {
  if (target === dialog && dirty && !confirm('Discard your changes?')) return;
  dirty = false;
  target.close();
}
for (const button of $$('[data-close]')) button.addEventListener('click', () => close(button.closest('dialog')));
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  close(dialog);
});
window.addEventListener('beforeunload', (event) => {
  if (dialog.open && dirty) event.preventDefault();
});

$('#add').addEventListener('click', attempt(() => openPerson(null)));
$('#search').addEventListener('input', (event) => {
  state.query = event.target.value;
  state.limit = PAGE;
  render();
});
$('#sort').addEventListener('change', (event) => {
  state.sort = event.target.value;
  render();
});
$('#more').addEventListener('click', () => {
  state.limit += PAGE;
  render();
});
$('#select-all').addEventListener('change', (event) => {
  for (const contact of visible()) state.selected[event.target.checked ? 'add' : 'delete'](contact.id);
  render();
});
$('#clear-selection').addEventListener('click', () => {
  state.selected.clear();
  render();
});
for (const button of $$('[data-bulk]')) {
  button.addEventListener('click', attempt(async () => {
    const action = button.dataset.bulk;
    const ids = [...state.selected];
    const value = $('#bulk-group').value.trim();
    if (action.endsWith('Group') && !value) throw new Error('Enter a group name.');
    if (action === 'delete' && !confirm(`Delete ${ids.length} people, with their files? This cannot be undone.`)) return;
    await bulk(action, ids, value);
    if (action === 'delete') state.selected.clear();
    render();
    toast('Done.');
  }));
}

$('#merge').addEventListener('click', () => {
  const chosen = state.contacts.filter((c) => state.selected.has(c.id));
  $('#merge-choices').replaceChildren(...chosen.map((c, i) => h('label', { class: 'check' },
    h('input', { type: 'radio', name: 'keep', value: c.id, checked: i === 0 }),
    [c.name, c.emails[0]?.value, c.phones[0]?.value].filter(Boolean).join(' · '))));
  $('#merge-dialog').returnValue = '';
  $('#merge-dialog').showModal();
});
$('#merge-dialog').addEventListener('close', attempt(async (event) => {
  if (event.target.returnValue !== 'merge') return;
  const keep = $('#merge-choices input:checked').value;
  await api('/contacts/merge', { method: 'POST', body: { ids: [keep, ...[...state.selected].filter((id) => id !== keep)] } });
  state.selected.clear();
  await load();
  toast('Merged.');
}));

attempt(async () => {
  const me = await api('/me');
  $('#sign-out').hidden = me.local;
  await load();
})();
