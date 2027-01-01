// The shell: the tabs at the top, the navigation panel, the header, and what is shared between tabs.
import { adminPage, forgetBackups } from './admin.js';
import { duplicatesPage } from './duplicates.js';
import { failed, readyForBulk, saving, setLayout, setSort, settled } from './grid.js';
import { forgetConversations, interactionsPage } from './interactions.js';
import { findDuplicates } from './matching.js';
import { dropPeople, peoplePage, showPerson } from './people.js';
import { href, navigate, onRoute, route, setParam } from './router.js';
import { settingsPage } from './settings.js';
import {
  $, $$, api, attempt, h, load, loadSetup, onChange, state, toast,
} from './ui.js';

const PAGE = 200;
const selected = new Set();
let limit = PAGE;
let viewKey = '';
// The row that a Shift-click selects from.
let anchor = null;
let page = null;
let ready = false;

function build() {
  const { page: name, params } = route();
  if (name === 'interactions') return interactionsPage(params);
  // Read again on the next visit, as contacts may have changed.
  forgetConversations();
  if (name === 'admin') return adminPage();
  forgetBackups();
  if (name === 'settings') return settingsPage(params);
  if (name === 'duplicates') return duplicatesPage(params, { limit });
  return peoplePage(params, { selected, limit, render });
}

/** The number of groups to resolve, on the tab. */
function showDuplicateCount() {
  $('#duplicate-count').textContent = findDuplicates(state.contacts).length || '';
}

function render() {
  if (!ready) return;
  const { page: name, params } = route();
  // What was ticked belongs to one view, and stays while it is searched.
  const key = [name, ...['view', 'group', 'folder', 'category', 'tag', 'tab', 'show'].map((p) => params.get(p))].join('|');
  const sameView = key === viewKey;
  if (!sameView) {
    viewKey = key;
    selected.clear();
    anchor = null;
    limit = PAGE;
  }
  const known = new Set((params.get('view') === 'trash' ? state.trash : state.contacts).map((item) => item.id));
  for (const id of selected) if (!known.has(id)) selected.delete(id);

  page = build();
  const focused = document.activeElement?.dataset?.focus;
  // Rendering again after a change keeps the place in the list or grid.
  const scrolled = ['#content', '#content .grid'].map((selector) => [selector, $(selector)?.scrollTop, $(selector)?.scrollLeft]);

  for (const link of $$('.topnav a[data-tab-name]')) {
    if (link.dataset.tabName === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  showDuplicateCount();
  document.title = `${page.title} · My Contact`;
  $('#sidebar-views').replaceChildren(...page.sidebar);
  $('#title').textContent = page.title;
  $('#count').textContent = page.count ?? '';

  const search = $('#search');
  search.closest('.search').hidden = !page.search;
  search.placeholder = page.search ?? '';
  search.setAttribute('aria-label', page.search ?? 'Search');
  if (document.activeElement !== search) search.value = params.get('q') ?? '';

  $('#sort').hidden = !page.sorts;
  if (page.sorts) {
    $('#sort').replaceChildren(...page.sorts.options.map(([value, label]) => h('option', { value, selected: value === page.sorts.value }, label)));
  }
  $('#layouts').hidden = !page.layout;
  for (const button of $$('#layouts button')) button.setAttribute('aria-pressed', String(button.dataset.layout === page.layout?.value));
  $('#add').hidden = !page.add;
  if (page.add) {
    $('#add').title = page.add.label;
    $('#add').setAttribute('aria-label', page.add.label);
  }

  // A row that was not saved stays as it is, with what was typed, and only moves to its new place.
  const unsaved = sameView ? $$('#content tr.failed').filter((row) => known.has(row.dataset.id)) : [];
  $('#content').replaceChildren(...[page.content].flat());
  for (const row of unsaved) {
    const redrawn = $(`#content tr[data-id="${row.dataset.id}"]`);
    if (redrawn) redrawn.replaceWith(row);
    else $('#content tbody')?.append(row);
  }
  if (!sameView) $('#content').scrollTop = 0;
  if (page.more) {
    $('#content').append(h('button', { type: 'button', id: 'more', onclick: () => { limit += PAGE; render(); } }, 'Show more'));
  }

  $('#bulk').replaceChildren(...(page.bulk ? [
    h('output', {}),
    ...page.bulk,
    h('button', { type: 'button', onclick: () => { selected.clear(); showSelection(); } }, 'Clear'),
  ].filter(Boolean) : []));
  showSelection();
  if (focused) $(`[data-focus="${focused}"]`)?.focus();
  if (sameView) {
    for (const [selector, top = 0, left = 0] of scrolled) $(selector)?.scrollTo(left, top);
  }

  // The popup follows the address.
  showPerson(name === 'people' ? params.get('id') : null);
}

// The order on screen, which stays as it is while cells are edited.
const rowIds = () => $$('#content input[name="ids"]').map((box) => box.value);

/** Ticks the rows that are chosen, and shows what can be done with them. */
function showSelection() {
  const boxes = $$('#content input[name="ids"]');
  for (const box of boxes) box.checked = selected.has(box.value);
  $('#bulk').hidden = !page.bulk || !selected.size;
  const output = $('#bulk output');
  if (output) output.textContent = `${selected.size} selected`;

  const ids = rowIds();
  const shown = ids.filter((id) => selected.has(id)).length;
  // Lists have no header row to hold the box that ticks them all.
  $('#select-shown').hidden = !$('#content .list');
  for (const all of $$('#select-all, #select-shown input')) {
    all.checked = shown > 0 && shown === ids.length;
    all.indeterminate = shown > 0 && shown < ids.length;
  }
}

// Counts and names in the navigation panel, without touching the grid that is being edited.
document.addEventListener('counts', () => {
  page = build();
  $('#sidebar-views').replaceChildren(...page.sidebar);
  showDuplicateCount();
});

onRoute(render);
onChange(render);
window.addEventListener('popstate', render);

/* Shift-click selects every row from the last one clicked, and Ctrl-click one more or less. */

// The tick box of the row that holds the element.
const rowBox = (element) => element.closest?.('#content .grid tbody tr, #content .list li')?.querySelector('input[name="ids"]');
const selects = (event) => event.shiftKey || event.ctrlKey || event.metaKey;
// The cell being typed in keeps its own Shift-click.
const isTypedIn = (element) => element === document.activeElement && element.matches('textarea, input:not([type=checkbox])');

function selectRows(id, on, range) {
  const ids = rowIds();
  const to = ids.indexOf(id);
  const from = range ? ids.indexOf(anchor) : -1;
  const start = from < 0 ? to : from;
  for (const each of ids.slice(Math.min(start, to), Math.max(start, to) + 1)) selected[on ? 'add' : 'delete'](each);
  anchor = id;
  showSelection();
}

// A click that selects must not also mark text or open the choices of a cell.
document.addEventListener('mousedown', (event) => {
  if (selects(event) && rowBox(event.target) && !isTypedIn(event.target)) event.preventDefault();
});

// Runs before the other click handlers, so that selecting does not also open a person.
document.addEventListener('click', (event) => {
  const box = rowBox(event.target);
  if (!box) return;
  if (event.target === box) {
    selectRows(box.value, box.checked, event.shiftKey);
  } else if (selects(event) && !isTypedIn(event.target)) {
    event.preventDefault();
    event.stopPropagation();
    selectRows(box.value, event.shiftKey || !selected.has(box.value), event.shiftKey);
  } else {
    anchor = box.value;
  }
}, true);

document.addEventListener('change', (event) => {
  const { target } = event;
  if (target.id === 'select-all' || target.closest('#select-shown')) {
    for (const id of rowIds()) selected[target.checked ? 'add' : 'delete'](id);
    showSelection();
  } else if (target.name === 'ids') {
    selected[target.checked ? 'add' : 'delete'](target.value);
    showSelection();
  }
});

/** Asks before doing what would lose a change that was not saved. */
function mayDiscard() {
  if (!failed()) return true;
  if (!confirm('A change was not saved. Discard it?')) return false;
  for (const row of $$('#content tr.failed')) row.classList.remove('failed');
  return true;
}

// Links within the app change the view without loading the page again.
document.addEventListener('click', attempt(async (event) => {
  const link = event.target.closest('a[data-nav], a[data-open]');
  // Clicks that open a new tab or window are left to the browser.
  if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const open = link.hasAttribute('data-open');
  const url = link.getAttribute('href');
  // What is shown next needs what edits in the grid are still saving.
  await settled();
  if (!mayDiscard()) return;
  if (!open && $('#sidebar').matches(':popover-open')) $('#sidebar').hidePopover();
  navigate(url, { replace: open });
}));

/* Search, sort and layout */

let searchTimer;
async function search() {
  clearTimeout(searchTimer);
  // Edits that are still saving belong in the results.
  await settled();
  const { page: name, params } = route();
  const query = $('#search').value;
  // A cell being edited is not taken away.
  const editing = document.activeElement?.matches('#content tbody :is(input, select)');
  if (!editing && query !== (params.get('q') ?? '') && !mayDiscard()) {
    $('#search').value = params.get('q') ?? '';
    return;
  }
  setParam('q', query);
  // Today has nothing to filter, so searching moves to everyone.
  if (name === 'people' && query && !['view', 'group', 'folder', 'category'].some((p) => params.get(p))) setParam('view', 'all');
  limit = PAGE;
  if (!editing) render();
}
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(search, 250);
});
$('#search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  search();
});

$('#sort').addEventListener('change', (event) => {
  const value = event.target.value;
  setSort(page.sorts.key, value, !page.sorts.descending.includes(value));
  render();
});
for (const button of $$('#layouts button')) {
  button.addEventListener('click', attempt(async () => {
    await settled();
    if (button.dataset.layout !== page.layout.value && !mayDiscard()) return;
    setLayout(page.layout.key, button.dataset.layout);
    render();
  }));
}
$('#add').addEventListener('click', attempt(() => page.add.run()));

/* Dragging onto a folder, category or group. Dragging a ticked person takes all ticked people along. */

const DRAG = 'application/x-contact-items';

// A grid row is dragged from anywhere on it, except the cell being typed in, where dragging selects text.
document.addEventListener('mousedown', (event) => {
  const row = event.target.closest?.('#content .grid tbody tr');
  if (row) row.draggable = !isTypedIn(event.target);
});

document.addEventListener('dragstart', (event) => {
  const source = event.target.closest?.('[data-drag]');
  // Text dragged out of the cell being typed in is not the row.
  if (!source?.draggable) return;
  const id = source.dataset.drag;
  const ids = selected.has(id) ? [...selected] : [id];
  // Without the link's address, so that dropping on a text field does not type it there.
  event.dataTransfer.clearData();
  event.dataTransfer.setData(DRAG, JSON.stringify(ids));
  event.dataTransfer.effectAllowed = 'move';
  if (ids.length > 1) toast(`Drop to move ${ids.length} together.`);
});

const dropTargetOf = (event) => {
  if (!event.dataTransfer.types.includes(DRAG)) return null;
  const element = event.target instanceof Element ? event.target : event.target.parentElement;
  return element.closest('[data-drop]');
};
const highlight = (target) => {
  for (const other of $$('.drop-target')) other.classList.remove('drop-target');
  target?.classList.add('drop-target');
};

document.addEventListener('dragover', (event) => {
  const target = dropTargetOf(event);
  highlight(target);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
});
document.addEventListener('dragend', () => highlight(null));
document.addEventListener('drop', attempt(async (event) => {
  const target = dropTargetOf(event);
  highlight(null);
  if (!target) return;
  event.preventDefault();
  const [kind, ...rest] = target.dataset.drop.split(':');
  const value = rest.join(':');
  const ids = JSON.parse(event.dataTransfer.getData(DRAG));
  await readyForBulk();
  await dropPeople(kind, value, ids, selected);
}));

/* The navigation panel is resized by dragging its edge or with the arrow keys. */

for (const splitter of $$('[data-resize]')) {
  const key = `${splitter.dataset.resize}-width`;
  const panel = splitter.previousElementSibling;
  const apply = (width) => {
    if (width) document.documentElement.style.setProperty(`--${key}`, `${width}px`);
    else document.documentElement.style.removeProperty(`--${key}`);
    splitter.setAttribute('aria-valuemax', window.innerWidth);
    splitter.setAttribute('aria-valuenow', panel.offsetWidth);
  };
  // Stores the width the panel got, which the style sheet keeps within limits.
  const resize = (width) => {
    apply(width);
    localStorage.setItem(key, panel.offsetWidth);
  };
  let start;
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    start = { x: event.clientX, width: panel.offsetWidth };
  });
  splitter.addEventListener('pointermove', (event) => {
    if (splitter.hasPointerCapture(event.pointerId)) resize(start.width + event.clientX - start.x);
  });
  splitter.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key];
    if (!step) return;
    event.preventDefault();
    resize(panel.offsetWidth + step);
  });
  splitter.addEventListener('dblclick', () => {
    localStorage.removeItem(key);
    apply();
  });
  apply(localStorage.getItem(key));
}

// An open menu would be left over the page when the window grows wide enough for the panel.
matchMedia('(max-width: 760px)').addEventListener('change', (event) => {
  if (!event.matches && $('#sidebar').matches(':popover-open')) $('#sidebar').hidePopover();
});

window.addEventListener('beforeunload', (event) => {
  if (saving() || failed()) event.preventDefault();
});

// The person and compare dialogs have their own, which ask before discarding changes. So does #resolve.
for (const button of $$('dialog:not(#person, #compare) [data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

if (location.pathname === '/') history.replaceState(null, '', href('people') + location.search);

attempt(async () => {
  state.me = await api('/me');
  $('#sign-out').hidden = state.me.local;
  await Promise.all([load(), loadSetup()]);
  ready = true;
  render();
})();
