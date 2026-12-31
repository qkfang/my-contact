// One group of duplicates side by side: the merged result, which can be edited, then every record.
import { FIELDS, SHOWN, comparable, control, read } from './compare.js';
import { completeness } from './matching.js';
import { NAME_PARTS, joinName, splitName } from './names.js';
import { itemRow } from './person.js';
import {
  $, $$, api, attempt, avatar, h, load, nameIn, toast,
} from './ui.js';

const dialog = $('#resolve');
// The records of the group, which of them to merge, and the controls of the result.
let session = null;

/** The one to keep comes first. */
const mergeIds = () => [session.keepId, ...session.people.map((p) => p.id)
  .filter((id) => id !== session.keepId && session.included.has(id))];

/** A record's value as text or a list. It is null when there is nothing to use. */
function display({ key, kind, none }, person) {
  const value = person[key];
  if (kind === 'check') return value ? 'Yes' : null;
  if (none) return nameIn(kind, value) || null;
  if (kind === 'items') {
    return value.length
      ? h('ul', {}, value.map((i) => h('li', {}, `${i.label ? `${i.label}: ` : ''}${i.value}${i.preferred ? ' ★' : ''}`)))
      : null;
  }
  if (kind === 'groups') return value.join(', ') || null;
  if (key === 'links') return value.length ? h('ul', {}, value.map((link) => h('li', {}, link))) : null;
  if (key === 'birthday') return value.replace(/^--/, '') || null;
  return value ? h('span', { class: 'value-text' }, String(value)) : null;
}

const resultControl = (field, person) => control(field, person, `${field.label}, merged result`);

function setControl(field, person) {
  const next = resultControl(field, person);
  session.controls[field.key].replaceWith(next);
  session.controls[field.key] = next;
}

/** The full name and its parts follow each other, as they do for one person. */
function syncName(key) {
  const { controls } = session;
  if (key === 'name') {
    const parts = splitName(controls.name.value, controls.company.value);
    for (const part of NAME_PARTS) controls[part].value = parts[part];
  } else if (NAME_PARTS.includes(key)) {
    const joined = joinName(Object.fromEntries(NAME_PARTS.map((part) => [part, controls[part].value])));
    if (joined) controls.name.value = joined;
  }
}

function use(field, person) {
  setControl(field, person);
  if (field.key === 'name') {
    for (const part of FIELDS.filter((f) => NAME_PARTS.includes(f.key))) setControl(part, person);
  } else {
    syncName(field.key);
  }
  session.edited = true;
}

function resultCell(field) {
  const element = resultControl(field, session.result);
  session.controls[field.key] = element;
  const touched = () => {
    session.edited = true;
    syncName(field.key);
  };
  return h('div', { class: 'cell result', oninput: touched },
    element,
    field.kind === 'items' ? h('button', {
      type: 'button', class: 'link',
      onclick: () => {
        session.controls[field.key].append(itemRow(field.key));
        session.edited = true;
      },
    }, `+ Add to ${field.label.toLowerCase()}`) : null);
}

function recordHead(person) {
  const { keepId, included } = session;
  return h('div', { class: 'record' },
    avatar(person),
    h('div', { class: 'lines' },
      h('strong', {}, person.name),
      h('small', {}, `${completeness(person)} fields · updated ${new Date(person.updatedAt).toLocaleDateString()}`),
      h('label', { class: 'check' }, h('input', {
        type: 'radio', name: 'resolve-keep', value: person.id, checked: person.id === keepId,
        onchange: attempt(() => choose(() => {
          session.keepId = person.id;
          session.included.add(person.id);
        })),
      }), 'Keep'),
      h('label', { class: 'check' }, h('input', {
        type: 'checkbox', 'data-include': person.id, checked: included.has(person.id),
        onchange: attempt((event) => {
          const on = event.target.checked;
          return choose(() => {
            if (on) {
              session.included.add(person.id);
              return;
            }
            session.included.delete(person.id);
            if (session.keepId === person.id) session.keepId = session.people.find((p) => session.included.has(p.id)).id;
          }, !on && included.size <= 2 ? 'Merging needs at least two records.' : '');
        }),
      }), 'Include in merge')));
}

function render() {
  const { people, included, keepId } = session;
  const kept = people.find((p) => p.id === keepId);
  const scrolled = $('.resolve-scroll', dialog);
  const [top, left] = [scrolled?.scrollTop ?? 0, scrolled?.scrollLeft ?? 0];
  session.controls = {};

  const row = (label, result, cell, attributes = {}) => h('div', { class: 'resolve-row', ...attributes },
    h('span', { class: 'name' }, label), result,
    people.map((person, i) => h('div', { class: `cell ${included.has(person.id) ? '' : 'excluded'}` }, cell(person, i))));
  const chosen = people.filter((p) => included.has(p.id));

  const fieldRow = (field) => {
    const differs = new Set(chosen.map((p) => comparable(field, p))).size > 1;
    return row(field.label, resultCell(field), (person, i) => {
      const value = display(field, person);
      if (value === null) return h('small', {}, '—');
      return [
        included.has(person.id) ? h('button', {
          type: 'button', class: 'icon use', title: 'Use this value in the result',
          'aria-label': `Use ${field.label.toLowerCase()} of record ${i + 1}, ${person.name}`,
          onclick: () => use(field, person),
        }, '←') : null,
        h('div', { class: 'value-of' }, value),
      ];
    }, { class: `resolve-row ${differs ? 'differs' : ''}`, 'data-row': field.key });
  };

  const shownRow = ({ key, label, list }) => {
    const all = chosen.flatMap(list);
    return row(label, h('div', { class: 'cell result' }, h('small', {}, all.length ? 'All are combined' : 'None')),
      (person) => {
        const items = list(person);
        return items.length ? h('ul', {}, items.map((text) => h('li', {}, text))) : h('small', {}, '—');
      }, { 'data-row': key });
  };

  const scroll = h('div', { class: 'resolve-scroll' },
    row('', h('div', { class: 'cell result' },
      h('div', { class: 'lines' },
        h('strong', {}, 'Merged result'),
        h('small', {}, `Saved to ${kept.name}. Edit anything before merging.`)),
      h('button', { type: 'button', onclick: attempt(() => choose(() => {})) }, 'Reset to suggestion')),
    recordHead, { class: 'resolve-row resolve-head' }),
    FIELDS.map(fieldRow),
    SHOWN.map(shownRow));
  // The content security policy refuses style attributes, so this is set through the object.
  scroll.style.setProperty('--records', people.length);

  $('#resolve-body').replaceChildren(
    h('header', { class: 'dialog-header' },
      h('div', { class: 'lines' },
        h('h2', { id: 'resolve-title' }, 'Resolve duplicates'),
        h('small', {}, 'The result is the suggested merge. Marked rows differ; use ← to take a value from a record.')),
      h('button', { type: 'button', class: 'icon', 'aria-label': 'Close', onclick: close }, '✕')),
    scroll,
    h('footer', {},
      h('small', {}, chosen.length === 2 ? 'The other record moves to Trash.' : `The other ${chosen.length - 1} records move to Trash.`),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', onclick: close }, 'Cancel'),
      h('button', { type: 'button', class: 'primary', id: 'resolve-merge', onclick: attempt(merge) },
        `Merge ${chosen.length} records`)));
  scroll.scrollTo(left, top);
}

/** Asks the server what merging the chosen records would give, and shows that as the result. */
async function suggest() {
  const current = session;
  const request = ++current.request;
  const result = await api('/contacts/merge/preview', { method: 'POST', body: { ids: mergeIds() } });
  if (current !== session || request !== current.request) return false;
  current.result = result;
  current.edited = false;
  return true;
}

/** Changes which records are merged or kept. That gives a new suggestion, which replaces the result. */
async function choose(change, refusal = '') {
  const restore = () => {
    for (const radio of $$('[name="resolve-keep"]', dialog)) radio.checked = radio.value === session.keepId;
    for (const box of $$('[data-include]', dialog)) box.checked = session.included.has(box.dataset.include);
  };
  if (refusal || (session.edited && !confirm('Replace your edits with a new suggestion?'))) {
    restore();
    if (refusal) toast(refusal, true);
    return;
  }
  const before = { keepId: session.keepId, included: new Set(session.included) };
  change();
  // The result on screen belongs to the choice before.
  $('#resolve-merge').disabled = true;
  try {
    if (await suggest()) render();
  } catch (error) {
    if (session) {
      Object.assign(session, before);
      restore();
      $('#resolve-merge').disabled = false;
    }
    throw error;
  }
}

async function merge() {
  const { people, controls } = session;
  const ids = mergeIds();
  const button = $('#resolve-merge');
  button.disabled = true;
  let merged;
  try {
    merged = await api('/contacts/merge', {
      method: 'POST',
      body: {
        ids,
        fields: Object.fromEntries(FIELDS.map((f) => [f.key, read(f, controls[f.key])])),
        versions: Object.fromEntries(people.filter((p) => ids.includes(p.id)).map((p) => [p.id, p.updatedAt])),
      },
    });
  } finally {
    button.disabled = false;
  }
  session = null;
  dialog.close();
  await load();
  toast(`Merged into ${merged.name}. ${ids.length - 1} moved to Trash.`);
}

function close() {
  if (session?.edited && !confirm('Discard your changes?')) return;
  session = null;
  dialog.close();
}

/** Ids come with the suggested one to keep first. */
export async function openResolve(ids) {
  const people = await Promise.all(ids.map((id) => api(`/contacts/${id}`)));
  session = { people, included: new Set(ids), keepId: ids[0], controls: {}, result: null, edited: false, request: 0 };
  if (!(await suggest())) return;
  $('#resolve-body').replaceChildren();
  render();
  dialog.showModal();
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || !dialog.open) return;
  event.preventDefault();
  close();
});
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  close();
});
window.addEventListener('beforeunload', (event) => {
  if (dialog.open && session?.edited) event.preventDefault();
});
