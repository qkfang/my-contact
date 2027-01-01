// The dialog for one person: details, relationships, activity and files.
import { ADDRESS_PARTS, formatAddress } from './addresses.js';
import { renderLinks } from './connections.js';
import { contactInteractions } from './interactions.js';
import { NAME_PARTS, joinName, splitName } from './names.js';
import { NONE } from './organise.js';
import { PHONE_PARTS, formatPhone, phoneParts } from './phones.js';
import { href, route, setParam } from './router.js';
import {
  $, $$, FACE_MESSAGES, api, attempt, avatar, changed, dropTarget, filingOptions, formatIso, h, icon, isoToday, load,
  loadConversations, savePhoto, size, state, toast,
} from './ui.js';

const dialog = $('#person');
const form = $('#details');
let person = null;
let dirty = false;
// The record that the Details form was filled from. Its updatedAt is the version that Save sends.
let filled = null;
let tab = 'details';
// Whose interactions the tab holds, and in which version of them.
let interactionsOf = '';
// The same for the log.
let logOf = '';

const ACTIONS = { created: 'Added', updated: 'Changed', trashed: 'Moved to Trash', restored: 'Restored' };
const SOURCES = { web: 'Web app', mcp: 'AI agent' };

const ROWS = {
  phones: { type: 'tel', placeholder: 'Phone number', label: 'mobile' },
  emails: { type: 'email', placeholder: 'Email address', label: 'home' },
  addresses: { type: 'text', placeholder: 'Street, city, postcode', label: 'home' },
  imAddresses: { type: 'text', placeholder: 'Account ID', label: '', labelPlaceholder: 'Service', list: 'services' },
};

/** The named parts of an address. They make up the line above them. */
function partFields(element, line, item) {
  const inputs = Object.entries(ADDRESS_PARTS).map(([part, label]) => h('input', {
    'data-part': part, value: item[part] ?? '', placeholder: label, 'aria-label': label, maxlength: 200, autocomplete: 'off',
  }));
  const compose = () => formatAddress(Object.fromEntries(inputs.map((input) => [input.dataset.part, input.value])));
  element.addEventListener('input', ({ target }) => {
    if (target.dataset.part) line.value = compose();
    // The parts no longer describe a line that was typed over.
    else if (target === line) for (const input of inputs) input.value = '';
  });
  return h('details', {}, h('summary', {}, 'Address parts'), h('div', { class: 'address-parts' }, inputs));
}

/** The boxes of a phone number, which make up the number that is saved, and the text it reads as. */
function phoneFields(line, item) {
  const parts = phoneParts(item);
  if (!parts.number) parts.number = item.value;
  else if (parts.countryCode) parts.countryCode = `+${parts.countryCode}`;
  const inputs = Object.entries(PHONE_PARTS).map(([part, label]) => h('input', {
    'data-part': part, type: 'tel', value: parts[part] ?? '', placeholder: label, 'aria-label': label,
    maxlength: part === 'number' ? 60 : 6,
  }));
  const text = h('span', { class: 'phone-text', 'aria-hidden': 'true' }, line.value);
  const holder = h('div', { class: 'phone-parts' }, inputs);
  holder.addEventListener('input', () => {
    line.value = formatPhone(Object.fromEntries(inputs.map((input) => [input.dataset.part, input.value])));
    text.textContent = line.value;
  });
  return h('div', { class: 'phone' }, text, holder);
}

/** One phone number, email address, address or account, with its label. */
export function itemRow(field, item = { label: ROWS[field].label, value: '' }) {
  const { type, placeholder, labelPlaceholder = 'Label', list = 'labels' } = ROWS[field];
  const line = h('input', { class: 'value', type, value: item.value, placeholder, 'aria-label': placeholder });
  const changed = () => element.dispatchEvent(new Event('input', { bubbles: true }));
  const preferred = h('button', {
    type: 'button', class: `icon star ${item.preferred ? 'on' : ''}`, 'aria-pressed': String(Boolean(item.preferred)),
    'aria-label': 'Preferred', title: 'Preferred. It is listed first.',
    onclick: () => {
      const on = preferred.getAttribute('aria-pressed') !== 'true';
      preferred.setAttribute('aria-pressed', String(on));
      preferred.classList.toggle('on', on);
      changed();
    },
  }, icon('star'));
  const element = h('div', { class: 'row' },
    h('input', { class: 'label', list, value: item.label, placeholder: labelPlaceholder, 'aria-label': labelPlaceholder, maxlength: 40 }),
    line,
    preferred,
    h('button', {
      type: 'button', class: 'icon', 'aria-label': 'Remove',
      onclick: () => {
        // Removing is a change, which the dialog has to hear about before the row is gone.
        changed();
        element.remove();
      },
    }, '✕'));
  if (field === 'addresses') element.append(partFields(element, line, item));
  if (field === 'phones') {
    line.type = 'hidden';
    line.after(phoneFields(line, item));
  }
  return element;
}

export const readRows = (holder) => $$('.row', holder)
  .map((r) => ({
    label: $('.label', r).value,
    value: $('.value', r).value,
    ...Object.fromEntries($$('[data-part]', r).filter((p) => p.value.trim()).map((p) => [p.dataset.part, p.value])),
    ...($('.star', r).getAttribute('aria-pressed') === 'true' && { preferred: true }),
  }))
  .filter((item) => item.value.trim());

function addRow(field, item) {
  const element = itemRow(field, item);
  $(`[data-rows="${field}"]`).append(element);
  return element;
}

export const mayClosePerson = () => !dirty || confirm('Discard your changes?');

function showTab(name) {
  tab = name;
  for (const button of $$('[role="tab"]', dialog)) button.setAttribute('aria-selected', String(button.dataset.tab === name));
  for (const panel of $$('[data-panel]', dialog)) panel.hidden = !panel.dataset.panel.split(' ').includes(name);
  renderInteractions();
  renderLog();
}

const logValue = (tag, text) => (text ? h(tag, {}, text) : h('em', {}, 'empty'));

/** Read when the tab is shown, and again once the person has changed. */
const renderLog = attempt(async () => {
  if (tab !== 'log' || !person) return;
  const key = `${person.id}|${person.updatedAt}`;
  if (key === logOf) return;
  logOf = key;
  const list = $('#change-log');
  list.replaceChildren(h('li', { class: 'empty' }, 'Loading…'));
  let entries;
  try {
    entries = await api(`/contacts/${person.id}/log`);
  } catch (error) {
    logOf = '';
    list.replaceChildren();
    throw error;
  }
  // Another person or version may have been asked for in the meantime.
  if (key !== logOf) return;
  list.replaceChildren(...entries.map((entry) => h('li', {},
    h('div', { class: 'lines' },
      h('strong', {}, `${ACTIONS[entry.action]} · ${new Date(entry.at).toLocaleString(undefined, {
        dateStyle: 'medium', timeStyle: 'medium',
      })}`),
      h('small', {}, [entry.by, SOURCES[entry.source]].filter(Boolean).join(' · ')),
      h('dl', { class: 'changes' }, entry.changes.map((change) => [
        h('dt', {}, change.field),
        h('dd', {}, logValue('del', change.from), ' → ', logValue('ins', change.to)),
      ]))))));
  if (!entries.length) list.append(h('li', { class: 'empty' }, 'No changes logged yet.'));
});

/** Read when the tab is shown, and again once the person has changed. */
function renderInteractions() {
  if (tab !== 'interaction' || !person) return;
  const key = `${person.id}|${person.updatedAt}`;
  if (key === interactionsOf) return;
  interactionsOf = key;
  $('#open-interactions').href = href('interactions', { who: person.id });
  $('#person-interactions').replaceChildren(contactInteractions(person.id));
}

function renderHeader() {
  $('#person-name').textContent = person?.name ?? 'New person';
  $('#person-avatar span').replaceChildren(avatar(person ?? { name: '+' }, 'large'));
  $('#photo-input').disabled = !person;

  const actions = [];
  if (person) {
    if (person.phones[0]) {
      actions.push(h('a', { href: `tel:${person.phones[0].value.replace(/[^\d+*#]/g, '')}` }, 'Call'),
        h('a', { href: `sms:${person.phones[0].value.replace(/[^\d+]/g, '')}` }, 'Message'));
    }
    if (person.emails[0]) actions.push(h('a', { href: `mailto:${person.emails[0].value}` }, 'Email'));
    if (state.setup.me === person.id) actions.push(h('span', { class: 'badge' }, 'This is you'));
    for (const link of person.links.slice(0, 4)) {
      const url = /^https?:\/\//i.test(link) ? link : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(link) ? `https://${link}` : null;
      if (url && URL.canParse(url)) {
        actions.push(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, new URL(url).hostname.replace(/^www\./, '')));
      }
    }
    const remove = (label, path, question) => h('button', {
      type: 'button', class: 'link',
      onclick: attempt(async () => {
        if (question && !confirm(question)) return;
        saved(await api(`/contacts/${person.id}/${path}`, { method: 'DELETE' }));
      }),
    }, label);
    if (person.photoVersion) actions.push(remove('Remove photo', 'photo'));
    if (person.faceCount) {
      actions.push(remove('Forget face', 'faces', `Stop recognising ${person.name} in photos?`));
    }
    actions.push(h('small', {}, [
      person.lastContactedAt ? `Last contact ${formatIso(person.lastContactedAt)}` : 'No contact logged',
      person.faceCount ? 'Recognised in photos' : null,
    ].filter(Boolean).join(' · ')));
  }
  $('#person-actions').replaceChildren(...actions);
}

function fillForm() {
  form.reset();
  // A new person starts in the group, folder or category being looked at.
  const view = route().params;
  const chosen = (name) => (view.get(name) === NONE ? '' : view.get(name) ?? '');
  form.elements.categoryId.replaceChildren(...filingOptions('categories', person?.categoryId ?? chosen('category'), 'No category'));
  form.elements.folderId.replaceChildren(...filingOptions('folders', person?.folderId ?? chosen('folder'), 'No folder'));
  for (const field of Object.keys(ROWS)) {
    $(`[data-rows="${field}"]`).replaceChildren();
    for (const item of person?.[field] ?? []) addRow(field, item);
  }
  if (!person) {
    addRow('phones');
    addRow('emails');
    form.elements.groups.value = chosen('group');
  } else {
    for (const name of ['name', ...NAME_PARTS, 'namePrefix', 'nameSuffix', 'nickname', 'relationship', 'howWeMet', 'company', 'jobTitle', 'notes']) {
      form.elements[name].value = person[name] ?? '';
    }
    form.elements.birthday.value = person.birthday.replace(/^--/, '');
    form.elements.groups.value = person.groups.join(', ');
    form.elements.links.value = person.links.join('\n');
    form.elements.favorite.checked = person.favorite;
    form.elements.archived.checked = Boolean(person.archived);
    form.elements.review.checked = Boolean(person.review);
    const days = person.keepInTouchDays;
    if (days && !$(`option[value="${days}"]`, form.elements.keepInTouchDays)) {
      form.elements.keepInTouchDays.append(h('option', { value: days }, `Every ${days} days`));
    }
    form.elements.keepInTouchDays.value = days ?? '';
  }
  $('#delete').hidden = !person;
  // A saved person is renamed through the name parts. A hidden box cannot be required.
  form.elements.name.closest('label').hidden = Boolean(person);
  form.elements.name.required = !person;
  filled = person;
  dirty = false;
}

function renderExtras() {
  // The tabs of the form stay open to a new person. The others need a saved one.
  const formTabs = form.dataset.panel.split(' ');
  for (const button of $$('[role="tab"]', dialog)) button.disabled = !person && !formTabs.includes(button.dataset.tab);
  $('[data-tab="files"]').textContent = person?.files.length ? `Files (${person.files.length})` : 'Files';
  const said = state.conversations.filter((c) => c.parties.some((p) => p.contactId && p.contactId === person?.id))
    .flatMap((c) => Object.values(c.channels))
    .reduce((sum, channel) => sum + channel.count, 0);
  $('[data-tab="interaction"]').textContent = said ? `Interaction (${said})` : 'Interaction';
  renderInteractions();
  renderLog();

  $('#timeline').replaceChildren(...(person?.interactions ?? []).map((entry) => h('li', {},
    h('div', { class: 'lines' },
      h('strong', {}, `${$(`#interaction option[value="${entry.type}"]`).textContent} · ${formatIso(entry.date)}`),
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
      h('small', {}, `${size(file.size)} · ${formatIso(file.uploadedAt)}`)),
    h('button', {
      type: 'button', class: 'icon', 'aria-label': `Delete ${file.name}`,
      onclick: attempt(async () => {
        if (!confirm(`Delete ${file.name}?`)) return;
        saved(await api(`/contacts/${person.id}/files/${file.id}`, { method: 'DELETE' }));
      }),
    }, '✕'))));

  // Names from an import for people who are not on file.
  $('#unlinked').replaceChildren(...(person?.relatedNames ?? []).map((entry, i) => h('li', {},
    h('div', { class: 'lines' }, h('strong', {}, entry.value), h('small', {}, entry.label)),
    h('button', {
      type: 'button', class: 'icon', 'aria-label': `Remove ${entry.value}`,
      onclick: attempt(async () => {
        if (!confirm(`Remove ${entry.value}?`)) return;
        saved(await api(`/contacts/${person.id}`, {
          method: 'PATCH',
          body: { relatedNames: person.relatedNames.filter((_, at) => at !== i), version: person.updatedAt },
        }));
      }),
    }, '✕'))));
  $('#unlinked-title').hidden = !person?.relatedNames.length;

  // A link also changes the other person, so everyone is read again.
  renderLinks(person, {
    open: openPerson,
    saved: async (updated) => {
      await load();
      saved(updated);
    },
  });
}

const EDITABLE = [
  'name', ...NAME_PARTS, 'namePrefix', 'nameSuffix', 'nickname', 'relationship', 'howWeMet', 'groups', 'company', 'jobTitle',
  'birthday', 'keepInTouchDays', 'categoryId', 'folderId', 'phones', 'emails', 'addresses', 'imAddresses', 'links', 'notes',
  'favorite', 'archived', 'review',
];
const editable = (record) => JSON.stringify(EDITABLE.map((field) => record[field] || null));

/** Takes in what the server now holds, without touching what is being typed in the form. */
function saved(updated) {
  const { interactions, files, face, ...summary } = updated;
  const index = state.contacts.findIndex((c) => c.id === updated.id);
  if (index < 0) state.contacts.push(summary);
  else state.contacts[index] = summary;
  if (person?.id === updated.id || !person) {
    person = updated;
    // The newer version is taken on only with the values it belongs to. A form with changes of its own
    // keeps the old one, so that saving it is refused instead of overwriting someone else's change.
    if (filled?.id === updated.id) {
      if (editable(filled) === editable(updated)) filled = updated;
      else if (!dirty) fillForm();
    }
    renderHeader();
    renderExtras();
    if (dialog.open) setParam('id', person.id);
  }
  changed();
}

export async function openPerson(id, openTab = 'details') {
  if (dirty && dialog.open && !confirm('Discard your changes?')) return;
  person = id ? await api(`/contacts/${id}`) : null;
  // Messages may have arrived since the tab was last filled.
  interactionsOf = '';
  logOf = '';
  renderHeader();
  fillForm();
  renderExtras();
  $('#interaction').reset();
  $('#interaction').elements.date.value = isoToday();
  showTab(openTab);
  if (!dialog.open) dialog.showModal();
  setParam('id', id ?? 'new');
  dialog.scrollTop = 0;
  if (!id) form.elements.name.focus();
}

/** The id of the person on screen, "new" for one not yet saved, or null. */
export const shownPerson = () => (dialog.open ? person?.id ?? 'new' : null);

/** Closes without asking, for when the address has moved elsewhere. */
export function closePerson() {
  dirty = false;
  person = null;
  dialog.close();
}

const readForm = () => {
  const value = (name) => form.elements[name].value;
  const rows = (field) => readRows($(`[data-rows="${field}"]`));
  return {
    name: value('name'),
    ...Object.fromEntries(NAME_PARTS.map((part) => [part, value(part)])),
    namePrefix: value('namePrefix'),
    nameSuffix: value('nameSuffix'),
    nickname: value('nickname'),
    relationship: value('relationship'),
    howWeMet: value('howWeMet'),
    groups: value('groups').split(/[,;，]/).map((g) => g.trim()).filter(Boolean),
    company: value('company'),
    jobTitle: value('jobTitle'),
    birthday: value('birthday'),
    keepInTouchDays: Number(value('keepInTouchDays')) || null,
    categoryId: value('categoryId') || null,
    folderId: value('folderId') || null,
    phones: rows('phones'),
    emails: rows('emails'),
    addresses: rows('addresses'),
    imAddresses: rows('imAddresses'),
    links: value('links').split('\n').map((l) => l.trim()).filter(Boolean),
    notes: value('notes'),
    favorite: form.elements.favorite.checked,
    archived: form.elements.archived.checked,
    review: form.elements.review.checked,
    // Refused when the person was changed somewhere else in the meantime.
    version: filled?.updatedAt,
  };
};

form.addEventListener('input', () => { dirty = true; });
// Saving from another tab with no name has to bring the name into view, or the browser cannot point at it.
form.addEventListener('invalid', () => showTab('details'), true);
// The full name fills in its parts as it is typed, and a corrected part rebuilds the full name.
form.addEventListener('input', ({ target }) => {
  const { elements } = form;
  if (target.name === 'name') {
    const parts = splitName(target.value, elements.company.value);
    for (const part of NAME_PARTS) elements[part].value = parts[part];
  } else if (NAME_PARTS.includes(target.name)) {
    elements.name.value = joinName(Object.fromEntries(NAME_PARTS.map((part) => [part, elements[part].value])));
  }
});
form.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const button = $('[type="submit"]', form);
  button.disabled = true;
  try {
    saved(await api(person ? `/contacts/${person.id}` : '/contacts', {
      method: person ? 'PUT' : 'POST', body: readForm(),
    }));
    fillForm();
    toast('Saved.');
    // A new number or address may be that of a conversation.
    await loadConversations();
    changed();
    renderExtras();
  } finally {
    button.disabled = false;
  }
}));
for (const button of $$('[data-add]')) {
  button.addEventListener('click', () => $('.value:not([type=hidden]), [data-part=number]', addRow(button.dataset.add)).focus());
}
for (const button of $$('[role="tab"]', dialog)) button.addEventListener('click', () => showTab(button.dataset.tab));

$('#delete').addEventListener('click', attempt(async () => {
  if (!confirm(`Move ${person.name} to Trash?`)) return;
  await api(`/contacts/${person.id}`, { method: 'DELETE' });
  dirty = false;
  dialog.close();
  setParam('id', null);
  await load();
}));

$('#interaction').addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const { date, type, note } = event.target.elements;
  saved(await api(`/contacts/${person.id}/interactions`, {
    method: 'POST', body: { date: date.value, type: type.value, note: note.value },
  }));
  note.value = '';
}));

dropTarget($('#drop'), $('#file-input'), attempt(async (list) => {
  if (!person || !list.length) return;
  const tooBig = list.find((file) => file.size > 25 * 1024 * 1024);
  if (tooBig) throw new Error(`${tooBig.name} is larger than 25 MB.`);
  const id = person.id;
  toast('Uploading…');
  // One at a time, so that any number of files stays within the limit for a request.
  for (const file of list) {
    const body = new FormData();
    body.append('files', file);
    saved(await api(`/contacts/${id}/files`, { method: 'POST', body }));
  }
  toast('Uploaded.');
}));

$('#photo-input').addEventListener('change', attempt(async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  toast('Reading the photo…');
  const updated = await savePhoto(person.id, file);
  saved(updated);
  toast(FACE_MESSAGES[updated.face]);
}));

function close() {
  if (dirty && !confirm('Discard your changes?')) return;
  closePerson();
  setParam('id', null);
}
for (const button of $$('[data-close]', dialog)) button.addEventListener('click', close);
// A person opened from the address may get no cancel event for Escape, so the key is handled too.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || !dialog.open) return;
  event.preventDefault();
  close();
});
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  close();
});
dialog.addEventListener('close', () => {
  // The browser can close a dialog itself. Another person may be open by the time this arrives.
  if (!dialog.open) setParam('id', null);
});
window.addEventListener('beforeunload', (event) => {
  if (dialog.open && dirty) event.preventDefault();
});

export const currentTab = () => tab;
