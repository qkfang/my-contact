// The Duplicates tab: each group of people who seem to be the same one, to be resolved.
import { navItem } from './grid.js';
import { REASONS, completeness, findDuplicates } from './matching.js';
import { matchesWords } from './organise.js';
import { openResolve } from './resolve.js';
import { href } from './router.js';
import {
  attempt, avatar, h, icon, state,
} from './ui.js';

const searchText = (c) => [
  c.name, c.nickname, c.company, ...c.emails.map((e) => e.value),
  ...c.phones.flatMap((p) => [p.value, p.value.replace(/[^\d+]/g, '')]),
].join('\n').toLowerCase();

// The most that can be merged at once.
const MAX_MERGE = 20;

function card({ contacts, reasons }) {
  const [keeper] = contacts;
  return h('section', { class: 'card duplicate-group' },
    h('header', {},
      h('h2', {}, keeper.name),
      h('span', { class: 'chips' }, reasons.map((r) => h('span', { class: 'chip' }, REASONS[r]))),
      h('button', {
        type: 'button', class: 'icon primary', title: 'Compare and merge', 'aria-label': `Compare and merge ${keeper.name}`,
        onclick: attempt(() => openResolve(contacts.slice(0, MAX_MERGE).map((c) => c.id))),
      }, icon('merge'))),
    h('ul', {}, contacts.map((c, i) => h('li', {},
      avatar(c),
      h('span', { class: 'lines' },
        h('strong', {}, c.name),
        h('small', {}, [c.emails[0]?.value, c.phones[0]?.value, c.company].filter(Boolean).join(' · ') || 'No contact details')),
      i === 0 ? h('span', { class: 'badge' }, 'Suggested keep') : null,
      h('small', {}, `${completeness(c)} fields`)))));
}

export function duplicatesPage(params, { limit }) {
  const groups = findDuplicates(state.contacts);
  const match = Object.hasOwn(REASONS, params.get('match') ?? '') ? params.get('match') : '';
  const query = params.get('q');
  const found = groups.filter((g) => (!match || g.reasons.includes(match))
    && g.contacts.some((c) => matchesWords(searchText(c), query)));
  const shown = found.slice(0, limit);
  const filter = (reason, label, symbol) => navItem({
    url: href('duplicates', { match: reason }),
    symbol,
    label,
    current: match === reason,
    count: reason ? groups.filter((g) => g.reasons.includes(reason)).length : groups.length,
  });

  return {
    title: 'Duplicates',
    count: found.length,
    search: 'Search duplicates',
    sidebar: [h('ul', {},
      filter('', 'All duplicates', 'people'),
      Object.entries(REASONS).map(([reason, label]) => filter(reason, label, 'merge')))],
    add: null,
    layout: null,
    sorts: null,
    bulk: null,
    more: found.length > shown.length,
    content: found.length
      ? [
        h('p', { class: 'aside' }, 'People who share a name, email address or phone number. Choose the merge button to compare a group and merge it.'),
        ...shown.map(card),
      ]
      : h('p', { class: 'empty' }, groups.length ? 'Nobody matches.' : 'No duplicates found.'),
  };
}
