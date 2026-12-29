// The dialog for one person: details, relationships, activity and files.
import { renderLinks } from './connections.js';
import { NONE } from './organise.js';
import { route, setParam } from './router.js';
import {
  $, $$, FACE_MESSAGES, api, attempt, avatar, changed, dropTarget, filingOptions, formatIso, h, isoToday, load,
  savePhoto, size, state, toast,
} from './ui.js';

const dialog = $('#person');
const form = $('#details');
let person = null;
let dirty = false;
let tab = 'details';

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
  tab = name;
  for (const button of $$('[role="tab"]', dialog)) button.setAttribute('aria-selected', String(button.dataset.tab === name));
  for (const panel of $$('[data-panel]', dialog)) panel.hidden = panel.dataset.panel !== name;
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
    for (const name of ['name', 'nickname', 'relationship', 'howWeMet', 'company', 'jobTitle', 'notes']) {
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
  for (const button of $$('[role="tab"]:not([data-tab="details"])', dialog)) button.disabled = !person;
  $('[data-tab="files"]').textContent = person?.files.length ? `Files (${person.files.length})` : 'Files';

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

  // A link also changes the other person, so everyone is read again.
  renderLinks(person, {
    open: openPerson,
    saved: async (updated) => {
      await load();
      saved(updated);
    },
  });
}

/** Takes in what the server now holds, without touching what is being typed in the form. */
function saved(updated) {
  const { interactions, files, face, ...summary } = updated;
  const index = state.contacts.findIndex((c) => c.id === updated.id);
  if (index < 0) state.contacts.push(summary);
  else state.contacts[index] = summary;
  if (person?.id === updated.id || !person) {
    person = updated;
    renderHeader();
    renderExtras();
    if (dialog.open) setParam('id', person.id);
  }
  changed();
}

export async function openPerson(id, openTab = 'details') {
  if (dirty && dialog.open && !confirm('Discard your changes?')) return;
  person = id ? await api(`/contacts/${id}`) : null;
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
  const rows = (field) => $$(`[data-rows="${field}"] .row`)
    .map((r) => ({ label: $('.label', r).value, value: $('.value', r).value }))
    .filter((item) => item.value.trim());
  return {
    name: value('name'),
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
    saved(await api(person ? `/contacts/${person.id}` : '/contacts', {
      method: person ? 'PUT' : 'POST', body: readForm(),
    }));
    fillForm();
    toast('Saved.');
  } finally {
    button.disabled = false;
  }
}));
for (const button of $$('[data-add]')) {
  button.addEventListener('click', () => $('.value', addRow(button.dataset.add)).focus());
}
for (const button of $$('[role="tab"]', dialog)) button.addEventListener('click', () => showTab(button.dataset.tab));

$('#delete').addEventListener('click', attempt(async () => {
  if (!confirm(`Delete ${person.name}, with their files and activity? This cannot be undone.`)) return;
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
