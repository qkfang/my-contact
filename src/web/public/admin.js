// The Admin page: backups of everything kept here, with the photos and files, in the app's storage.
import { navItem } from './grid.js';
import { href } from './router.js';
import {
  api, attempt, changed, h, icon, size, toast,
} from './ui.js';

// Null until read, and read again on the next visit.
let backups = null;
let loading = null;
let working = false;

export function forgetBackups() {
  backups = null;
  loading = null;
}

function load() {
  if (loading) return;
  const request = loading = api('/backups').catch((error) => {
    toast(error.message, true);
    return [];
  }).then((found) => {
    if (loading !== request) return;
    backups = found;
    loading = null;
    changed();
  });
}

const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const count = (number, one, many) => `${number} ${number === 1 ? one : many}`;

const backUp = attempt(async () => {
  working = true;
  changed();
  try {
    const made = await api('/backups', { method: 'POST' });
    toast(`Backed up ${count(made.people, 'person', 'people')} and ${count(made.files, 'photo or file', 'photos and files')}.`);
  } finally {
    working = false;
    forgetBackups();
    changed();
  }
});

function row(backup) {
  const made = when(backup.createdAt);
  return h('tr', {},
    h('td', {}, made),
    h('td', {}, size(backup.size)),
    h('td', {},
      h('a', { class: 'button', href: `/api/backups/${backup.id}`, download: true }, icon('download'), 'Download'),
      h('button', {
        type: 'button', class: 'icon', title: 'Delete', 'aria-label': `Delete the backup of ${made}`,
        onclick: attempt(async () => {
          if (!confirm(`Delete the backup of ${made}?`)) return;
          await api(`/backups/${backup.id}`, { method: 'DELETE' });
          forgetBackups();
          changed();
          toast('Deleted.');
        }),
      }, icon('trash'))));
}

export function adminPage() {
  if (!backups) load();
  return {
    title: 'Backups',
    count: backups?.length ?? null,
    search: null, add: null, layout: null, sorts: null, bulk: null, more: false,
    sidebar: [h('ul', {}, navItem({
      url: href('admin'), symbol: 'backup', label: 'Backups', current: true, count: backups?.length,
    }))],
    content: h('div', { class: 'settings' },
      h('p', { class: 'aside' }, 'A backup holds your people, including those in Trash, with their relationships, activity, ',
        'photos and files, and your categories, folders, profile and conversations. It is kept in this app’s storage, ',
        'so download it to keep a copy elsewhere. Face descriptions and AI agent tokens are left out.'),
      h('div', {}, h('button', {
        type: 'button', class: 'primary', disabled: working, 'data-focus': 'back-up', onclick: backUp,
      }, icon('backup'), working ? 'Backing up…' : 'Back up now')),
      backups?.length
        ? h('div', { class: 'settings-table' }, h('table', { class: 'backups' },
          h('thead', {}, h('tr', {}, ['Date', 'Size', ''].map((heading) => h('th', {}, heading)))),
          h('tbody', {}, backups.map(row))))
        : h('p', { class: 'empty' }, backups ? 'No backups yet.' : 'Loading…')),
  };
}
