// The categories and folders that people are filed in.
import { navItem } from './grid.js';
import { COLOURS, byName, descendants, folderNodes } from './organise.js';
import { href } from './router.js';
import {
  api, attempt, changed, h, icon, load, loadSetup, state, toast,
} from './ui.js';

const TABS = {
  categories: {
    title: 'Categories', one: 'category', symbol: 'category', field: 'categoryId',
    help: 'A person has one category.',
  },
  folders: {
    title: 'Folders', one: 'folder', symbol: 'folder', field: 'folderId',
    help: 'Folders can hold folders. Deleting one moves what it holds up a level.',
  },
};

async function save(method, path, body, message = 'Saved.') {
  try {
    state.setup = await api(`/setup/${path}`, { method, body });
    changed();
    toast(message);
  } catch (error) {
    // Puts the stored value back in place of the one that was rejected.
    changed();
    throw error;
  }
}

const colourSelect = (value, label, attributes = {}) => h('select', { name: 'colour', 'aria-label': label, ...attributes },
  COLOURS.map((name, i) => h('option', { value: i, selected: i === value }, name)));

const parentSelect = (value, label, exclude, attributes = {}) => h('select', { name: 'parentId', 'aria-label': label, ...attributes },
  h('option', { value: '' }, 'Top level'),
  folderNodes(state.setup.folders).filter(({ folder }) => !exclude?.has(folder.id)).map(({ folder, depth }) =>
    h('option', { value: folder.id, selected: folder.id === value }, `${'\u2003'.repeat(depth)}${folder.name}`)));

function addForm(tab) {
  const { one } = TABS[tab];
  const name = h('input', { name: 'name', placeholder: `New ${one} name`, 'aria-label': `New ${one} name`, required: true, maxlength: 60, 'data-focus': 'add' });
  const colour = tab === 'categories' ? colourSelect(state.setup.categories.length % COLOURS.length, 'Colour') : null;
  const parent = tab === 'folders' ? parentSelect('', 'Inside folder') : null;
  return h('form', {
    class: 'add-form', autocomplete: 'off',
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const value = name.value;
      name.value = '';
      try {
        await save('POST', tab, {
          name: value,
          ...(colour && { colour: Number(colour.value) }),
          ...(parent && { parentId: parent.value || null }),
        }, 'Added.');
      } catch (error) {
        const field = document.querySelector('.add-form [name="name"]');
        if (field) field.value = value;
        throw error;
      }
    }),
  }, name, colour, parent, h('button', { type: 'submit', class: 'primary' }, 'Add'));
}

function settingRow(tab, item, depth) {
  const path = `${tab}/${item.id}`;
  const change = (body) => attempt(() => save('PATCH', path, body))();
  const name = h('input', {
    value: item.name, 'aria-label': 'Name', maxlength: 100, 'data-focus': `${item.id}-name`,
    onchange: (event) => change({ name: event.target.value }),
  });
  const chosen = tab === 'folders'
    ? parentSelect(item.parentId, `Folder that contains ${item.name}`, descendants(state.setup.folders, item.id), {
      'data-focus': `${item.id}-parent`, onchange: (event) => change({ parentId: event.target.value || null }),
    })
    : colourSelect(item.colour, `Colour of ${item.name}`, {
      'data-focus': `${item.id}-colour`, onchange: (event) => change({ colour: Number(event.target.value) }),
    });

  return h('tr', {},
    h('td', {}, h('div', { class: `setting-name depth-${Math.min(depth, 4)}` },
      tab === 'folders' ? icon('folder') : h('span', { class: `dot hue-${item.colour}` }), name)),
    h('td', {}, chosen),
    h('td', { class: 'used' }, String(state.contacts.filter((c) => c[TABS[tab].field] === item.id).length)),
    h('td', {}, h('button', {
      type: 'button', class: 'icon', title: 'Delete', 'aria-label': `Delete ${item.name}`,
      onclick: attempt(async () => {
        if (!confirm(`Delete the ${TABS[tab].one} “${item.name}”? The people in it are kept.`)) return;
        await api(`/setup/${path}`, { method: 'DELETE' });
        await Promise.all([loadSetup(), load()]);
        toast('Deleted.');
      }),
    }, icon('trash'))));
}

export function settingsPage(params) {
  const tab = Object.hasOwn(TABS, params.get('tab') ?? '') ? params.get('tab') : 'categories';
  const { title, one, help } = TABS[tab];
  const rows = tab === 'folders'
    ? folderNodes(state.setup.folders).map(({ folder, depth }) => settingRow(tab, folder, depth))
    : [...state.setup.categories].sort(byName).map((item) => settingRow(tab, item, 0));
  const headings = ['Name', tab === 'folders' ? 'Inside' : 'Colour', 'People', ''];

  return {
    title,
    count: state.setup[tab].length,
    search: null, add: null, layout: null, sorts: null, bulk: null, ids: [], more: false,
    sidebar: [h('ul', {}, Object.entries(TABS).map(([id, t]) => navItem({
      url: href('settings', { tab: id }), symbol: t.symbol, label: t.title, current: id === tab,
      count: state.setup[id].length,
    })))],
    content: h('div', { class: 'settings' },
      h('p', { class: 'aside' }, `${help} Changes are saved as you make them.`),
      addForm(tab),
      rows.length
        ? h('div', { class: 'settings-table' }, h('table', {},
          h('thead', {}, h('tr', {}, headings.map((heading) => h('th', {}, heading)))),
          h('tbody', {}, rows)))
        : h('p', { class: 'empty' }, `No ${title.toLowerCase()} yet. Add your first ${one} above.`)),
  };
}
