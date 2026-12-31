// Two people side by side, to merge duplicates by hand. Each side is saved and deleted on its own.
import { itemRow, readRows } from './person.js';
import { graphOf, relationLabel } from './relations.js';
import {
  $, $$, api, attempt, avatar, filingOptions, formatIso, h, load, size, state, toast,
} from './ui.js';

const dialog = $('#compare');
let sides = [];

// "adds" means that an arrow adds to what is there, so nothing is lost.
export const FIELDS = [
  { key: 'name', label: 'Name' },
  { key: 'namePrefix', label: 'Prefix' },
  { key: 'firstName', label: 'First name' },
  { key: 'middleName', label: 'Middle name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'nameSuffix', label: 'Suffix' },
  { key: 'nickname', label: 'Nickname' },
  { key: 'relationship', label: 'Who they are' },
  { key: 'howWeMet', label: 'How we met' },
  { key: 'company', label: 'Company' },
  { key: 'jobTitle', label: 'Job title' },
  { key: 'birthday', label: 'Birthday' },
  { key: 'keepInTouchDays', label: 'Keep in touch (days)', kind: 'number' },
  { key: 'categoryId', label: 'Category', kind: 'categories', none: 'No category' },
  { key: 'folderId', label: 'Folder', kind: 'folders', none: 'No folder' },
  { key: 'favorite', label: 'Favorite', kind: 'check' },
  { key: 'archived', label: 'Archived', kind: 'check' },
  { key: 'review', label: 'Review', kind: 'check' },
  { key: 'phones', label: 'Phones', kind: 'items' },
  { key: 'emails', label: 'Emails', kind: 'items' },
  { key: 'addresses', label: 'Addresses', kind: 'items' },
  { key: 'imAddresses', label: 'Instant messaging', kind: 'items' },
  { key: 'links', label: 'Websites', kind: 'lines' },
  { key: 'groups', label: 'Groups', kind: 'groups', adds: true },
  { key: 'notes', label: 'Notes', kind: 'lines', adds: true },
];

/** Shown to help choose, and not copied. */
export const SHOWN = [
  { key: 'files', label: 'Files', list: (p) => p.files.map((f) => `${f.name} (${size(f.size)})`) },
  { key: 'activity', label: 'Activity', list: (p) => p.interactions.map((i) => [formatIso(i.date), i.type, i.note].filter(Boolean).join(' · ')) },
  {
    key: 'relations',
    label: 'Relationships',
    list: (p) => [
      ...(graphOf(state.contacts).get(p.id) ?? [])
        .map((e) => `${relationLabel(e.type)}: ${state.contacts.find((c) => c.id === e.id).name}`),
      ...p.relatedNames.map((r) => `${r.label}: ${r.value} (not in your contacts)`),
    ],
  },
];

const splitGroups = (value) => value.split(/[,;，]/).map((g) => g.trim()).filter(Boolean);
const rows = (field, items) => (items.length ? items : [undefined]).map((item) => itemRow(field, item));

export function control(field, person, label) {
  const { key, kind } = field;
  const value = person[key];
  if (kind === 'check') return h('input', { type: 'checkbox', checked: Boolean(value), 'aria-label': label });
  if (field.none) return h('select', { 'aria-label': label }, filingOptions(kind, value, field.none));
  if (kind === 'items') return h('div', { role: 'group', 'aria-label': label }, rows(key, value));
  if (kind === 'lines') {
    const area = h('textarea', { rows: 3, 'aria-label': label });
    area.value = key === 'links' ? value.join('\n') : value ?? '';
    return area;
  }
  const shown = kind === 'groups' ? value.join(', ') : key === 'birthday' ? value.replace(/^--/, '') : value ?? '';
  return h('input', { type: kind === 'number' ? 'number' : 'text', value: shown, 'aria-label': label, autocomplete: 'off' });
}

export function read({ key, kind, none }, element) {
  if (kind === 'check') return element.checked;
  if (none) return element.value || null;
  if (kind === 'items') return readRows(element);
  if (kind === 'number') return Number(element.value) || null;
  if (kind === 'groups') return splitGroups(element.value);
  if (key === 'links') return element.value.split('\n').map((l) => l.trim()).filter(Boolean);
  return element.value;
}

export function comparable({ key, kind }, person) {
  const value = person[key];
  if (kind === 'check') return String(Boolean(value));
  // The order of the properties does not matter, nor does the order of the items.
  if (kind === 'items') return JSON.stringify(value.map((i) => JSON.stringify(Object.entries(i).sort())).sort());
  if (kind === 'groups') return JSON.stringify(value.map((g) => g.toLowerCase()).sort());
  if (key === 'links') return JSON.stringify([...value].sort());
  return String(value ?? '').replace(/\r\n/g, '\n').trim();
}

function mark() {
  const [left, right] = sides.map((side) => side.person);
  for (const row of $$('[data-row]', dialog)) {
    const field = FIELDS.find((f) => f.key === row.dataset.row);
    const shown = SHOWN.find((f) => f.key === row.dataset.row);
    const differs = field
      ? comparable(field, left) !== comparable(field, right)
      : JSON.stringify(shown.list(left).sort()) !== JSON.stringify(shown.list(right).sort());
    row.classList.toggle('differs', differs);
  }
}

/** Puts the stored values of one side into its cells. */
function fill(side) {
  const { person, position } = side;
  side.head.replaceChildren(avatar(person), h('div', { class: 'lines' },
    h('strong', {}, person.name), h('small', {}, `Updated ${new Date(person.updatedAt).toLocaleString()}`)));
  for (const field of FIELDS) {
    side.controls[field.key] = control(field, person, `${field.label}, ${position} person`);
    side.cells[field.key].replaceChildren(side.controls[field.key]);
  }
  for (const { key, list } of SHOWN) {
    const items = list(person);
    side.cells[key].replaceChildren(items.length
      ? h('ul', {}, items.map((text) => h('li', {}, text)))
      : h('small', {}, 'None'));
  }
}

function copy(field, from, to) {
  if (to.gone) throw new Error('That person is in Trash.');
  const source = from.controls[field.key];
  const target = to.controls[field.key];
  if (field.kind === 'check') {
    target.checked = source.checked;
  } else if (field.kind === 'items') {
    target.replaceChildren(...rows(field.key, readRows(source)));
  } else if (field.kind === 'groups') {
    const all = splitGroups(`${target.value},${source.value}`);
    target.value = [...new Map(all.map((g) => [g.toLowerCase(), g])).values()].join(', ');
  } else if (field.adds) {
    if (!target.value.trim()) target.value = source.value;
    else if (!target.value.includes(source.value.trim())) target.value = `${target.value.trimEnd()}\n\n${source.value}`;
  } else {
    target.value = source.value;
  }
  target.classList.add('merged');
  to.dirty = true;
}

async function save(side) {
  const body = Object.fromEntries(FIELDS.map((f) => [f.key, read(f, side.controls[f.key])]));
  side.person = await api(`/contacts/${side.person.id}`, {
    method: 'PUT', body: { ...body, version: side.person.updatedAt },
  });
  side.dirty = false;
  await load();
  fill(side);
  mark();
  toast('Saved.');
}

async function remove(side) {
  if (!confirm(`Move “${side.person.name}” to Trash?`)) return;
  await api(`/contacts/${side.person.id}`, { method: 'DELETE' });
  side.gone = true;
  side.dirty = false;
  for (const element of [...Object.values(side.cells), side.actions].flatMap((e) => $$('input, select, textarea, button', e))) {
    element.disabled = true;
  }
  $('small', side.head).textContent = 'Moved to Trash';
  await load();
  toast('Moved to Trash.');
}

const unsaved = () => sides.some((side) => side.dirty);

function close() {
  if (unsaved() && !confirm('Discard your changes?')) return;
  sides = [];
  dialog.close();
}

function build() {
  const row = (label, cells, moves = [], attributes = {}) => h('div', { class: 'compare-row', ...attributes },
    h('span', { class: 'name' }, label), cells[0], h('span', { class: 'moves' }, moves), cells[1]);
  const [left, right] = sides;
  const cellsFor = (key) => sides.map((side) => {
    const cell = h('div', { class: 'cell', oninput: () => { side.dirty = true; }, onchange: () => { side.dirty = true; } });
    side.cells[key] = cell;
    return cell;
  });
  const arrow = (field, from, to, symbol) => {
    const title = `${field.adds ? 'Add' : 'Copy'} to the ${to.position} person`;
    return h('button', {
      type: 'button', class: 'icon', title, 'aria-label': `${title}: ${field.label.toLowerCase()}`,
      onclick: attempt(() => copy(field, from, to)),
    }, symbol);
  };

  for (const side of sides) {
    const run = (work) => attempt(async () => {
      const buttons = $$('button', side.actions);
      for (const button of buttons) button.disabled = true;
      try {
        await work(side);
      } finally {
        for (const button of buttons) button.disabled = Boolean(side.gone);
      }
    });
    side.head = h('div', { class: 'side' });
    side.actions = h('div', { class: 'compare-actions' },
      h('button', { type: 'button', class: 'primary', onclick: run(save) }, 'Save'),
      h('button', { type: 'button', class: 'danger', onclick: run(remove) }, 'Delete'));
  }

  $('#compare-body').replaceChildren(
    h('header', { class: 'dialog-header' },
      h('div', { class: 'lines' },
        h('h2', { id: 'compare-title' }, 'Compare'),
        h('small', {}, 'Marked rows differ. Use the arrows to copy a value across, save the person to keep, then delete the other.')),
      h('button', { type: 'button', class: 'icon', 'aria-label': 'Close', onclick: close }, '✕')),
    row('', sides.map((side) => side.head)),
    ...FIELDS.map((field) => row(field.label, cellsFor(field.key),
      [arrow(field, left, right, '→'), arrow(field, right, left, '←')], { 'data-row': field.key })),
    ...SHOWN.map(({ key, label }) => row(label, cellsFor(key), [], { 'data-row': key })),
    row('', sides.map((side) => side.actions), [], { class: 'compare-row compare-end' }),
  );
  for (const side of sides) fill(side);
  mark();
}

export async function openCompare(leftId, rightId) {
  const people = await Promise.all([leftId, rightId].map((id) => api(`/contacts/${id}`)));
  sides = people.map((person, i) => ({
    person, position: i ? 'right' : 'left', controls: {}, cells: {}, dirty: false, gone: false,
  }));
  build();
  dialog.showModal();
  dialog.scrollTop = 0;
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || !dialog.open || $('#person').open) return;
  event.preventDefault();
  close();
});
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  close();
});
window.addEventListener('beforeunload', (event) => {
  if (dialog.open && unsaved()) event.preventDefault();
});
