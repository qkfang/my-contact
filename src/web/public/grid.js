// What the tabs share: the navigation panel's items and the editable grid.
import { $, attempt, h, icon, toast } from './ui.js';

/* Navigation panel */

export function navItem({ url, symbol, colour, label, count, current, drop, depth = 0 }) {
  return h('li', { class: depth ? `depth-${Math.min(depth, 4)}` : false },
    h('a', { href: url, 'data-nav': true, 'data-drop': drop, 'aria-current': current ? 'page' : false },
      colour === undefined ? icon(symbol) : h('span', { class: `dot hue-${colour}` }),
      h('span', { class: 'clip' }, label),
      count === undefined ? null : h('span', { class: 'count' }, String(count))));
}

export function navButton(symbol, label, run) {
  return h('li', {}, h('button', { type: 'button', onclick: attempt(run) }, icon(symbol), h('span', { class: 'clip' }, label)));
}

/** A part of the panel that stays closed in this browser once it is closed. */
export function section(name, title, manage, items) {
  const key = `${name}-closed`;
  return h('details', {
    'data-section': name,
    open: !localStorage.getItem(key),
    ontoggle: (event) => (event.target.open ? localStorage.removeItem(key) : localStorage.setItem(key, 'true')),
  },
  h('summary', {}, h('h2', {}, title, manage
    ? h('a', { href: manage, 'data-nav': true, title: `Manage ${title.toLowerCase()}`, 'aria-label': `Manage ${title.toLowerCase()}` }, icon('edit'))
    : null)),
  h('ul', {}, items));
}

/* Layout and sorting, remembered in this browser */

export const layoutOf = (page) => (localStorage.getItem(`${page}-layout`) === 'list' ? 'list' : 'grid');
export const setLayout = (page, layout) => localStorage.setItem(`${page}-layout`, layout);

export const sortOf = (key) => JSON.parse(localStorage.getItem(`${key}-sort`));
export const setSort = (key, column, ascending) =>
  localStorage.setItem(`${key}-sort`, JSON.stringify({ key: column, ascending }));

export function sortHeader({ key, label, symbol, narrow }, sort, onSort) {
  const active = sort?.key === key;
  return h('th', {
    class: `${narrow ? 'narrow' : ''} col-${key}`,
    'aria-sort': active ? (sort.ascending ? 'ascending' : 'descending') : false,
  },
  h('button', {
    type: 'button', class: 'sort', title: symbol ? `Sort by ${label.toLowerCase()}` : false,
    'data-focus': `sort-${key}`, onclick: () => onSort(key, !(active && sort.ascending)),
  }, symbol ? [icon(symbol), h('span', { class: 'hidden-label' }, label)] : label));
}

export const pickCell = (id, name, selected) => h('td', { class: 'pick' },
  h('input', { type: 'checkbox', name: 'ids', value: id, checked: selected.has(id), 'aria-label': `Select ${name}` }));

export const pickHeader = () => h('th', { class: 'narrow pick' },
  h('input', { type: 'checkbox', id: 'select-all', 'aria-label': 'Select all' }));

export const favourite = (checked, name, field = 'favorite') => h('label', { class: 'fav', title: 'Favorite' },
  h('input', { type: 'checkbox', 'data-field': field, checked, 'aria-label': `Favorite ${name}` }),
  icon('star'));

/* Saving rows */

const saves = new Map();
let waiting = 0;

/** One request at a time for each row, so that the last change wins. */
export function queueSave(row, work) {
  waiting++;
  const next = (saves.get(row.dataset.id) ?? Promise.resolve()).then(async () => {
    try {
      await work();
      row.classList.remove('failed');
      toast('Saved.');
    } catch (error) {
      row.classList.add('failed');
      toast(error.message, true);
    } finally {
      waiting--;
    }
  });
  saves.set(row.dataset.id, next);
}

export const settled = () => Promise.all(saves.values());
export const saving = () => waiting > 0;
export const failed = () => Boolean($('#content tr.failed'));

/** What a bulk action waits for. It does not run over a change that was not saved. */
export async function readyForBulk() {
  await settled();
  if (failed()) throw new Error('Fix the row that was not saved first.');
}
