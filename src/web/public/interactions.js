// The Interaction tab: each person on the left, and everything said with them, by text, call, email and
// chat, on one timeline on the right.
import { navButton, navItem } from './grid.js';
import { openImport, onImported } from './message-import.js';
import { CHANNELS, addressKey, personKey } from './messaging.js';
import { href, navigate, route } from './router.js';
import {
  api, attempt, avatar, byId, changed, h, icon, state, toast,
} from './ui.js';

const CHANNEL = {
  sms: { label: 'SMS', one: 'SMS', symbol: 'chat' },
  call: { label: 'Calls', one: 'Call', symbol: 'phone' },
  email: { label: 'Email', one: 'Email', symbol: 'mail' },
  chat: { label: 'Chat', one: 'Chat', symbol: 'chats' },
};

let conversations = null;
let loading = null;
// The timeline on screen, with its messages once they have arrived.
let thread = null;
// The address being linked to a contact.
let linking = null;
let listTop = 0;
// How far each timeline is scrolled up from its latest message.
const fromBottom = new Map();

/** What is shown next is read again. */
export function forgetConversations() {
  conversations = null;
  loading = null;
  thread = null;
}
onImported(forgetConversations);

function loadList() {
  if (loading) return;
  const request = loading = api('/conversations').catch((error) => {
    toast(error.message, true);
    return null;
  }).then((found) => {
    if (loading !== request) return;
    conversations = found ?? [];
    // The flags on people follow what was just imported, linked or deleted.
    if (found) state.conversations = found;
    loading = null;
    changed();
  });
}

const timelinePath = (who, channel, before = '') => `/timeline?${new URLSearchParams({ who, channel, before })}`;

function loadThread(who, channel) {
  const key = `${who}|${channel}`;
  if (thread?.key !== key) {
    const opened = thread = { key, data: null };
    linking = null;
    api(timelinePath(who, channel)).then((data) => { opened.data = data; }, (error) => { opened.error = error.message; })
      .then(() => { if (thread === opened) changed(); });
  }
  return thread;
}

/* What is shown of a party, a time and a call */

const contactOf = (party) => (party.contactId ? byId(party.contactId) : null);
const nameOf = (party) => contactOf(party)?.name ?? party.name;
const faceOf = (party, extra) => avatar(contactOf(party) ?? { name: /^[+\d]/.test(party.name) ? '#' : party.name }, extra);

const time = (at) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayOf = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
function shortDate(at) {
  const date = new Date(at);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return time(at);
  return date.toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() && { year: '2-digit' }),
  });
}

function callName({ status, direction }) {
  if (status === 'missed') return direction === 'out' ? 'Call not answered' : 'Missed call';
  if (status === 'voicemail') return 'Voicemail';
  if (status === 'rejected') return 'Declined call';
  return direction === 'out' ? 'Outgoing call' : 'Incoming call';
}
const lasted = (seconds) => (seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)} min ${seconds % 60} sec`);

/* The list of people */

/** One entry for each person, from the conversations they are in, the latest first. */
function peopleOf(list) {
  const people = new Map();
  for (const conversation of list) {
    for (const party of conversation.parties) {
      const who = personKey(party);
      const person = people.get(who)
        ?? { who, party, addresses: new Set(), conversations: new Set(), counts: {}, latest: null };
      people.set(who, person);
      person.addresses.add(party.address);
      // Two numbers of one person can both be in a group.
      if (person.conversations.has(conversation)) continue;
      person.conversations.add(conversation);
      for (const [kind, last] of Object.entries(conversation.channels)) {
        person.counts[kind] = (person.counts[kind] ?? 0) + last.count;
        if (!person.latest || last.at > person.latest.at) {
          person.latest = { ...last, kind, group: conversation.parties.length > 1 };
        }
      }
    }
  }
  return [...people.values()].sort((a, b) => b.latest.at.localeCompare(a.latest.at));
}

const previewOf = ({ kind, direction, text, status, group }) => `${group ? 'Group · ' : ''}${
  kind === 'call' ? callName({ status, direction }) : `${direction === 'out' ? 'You: ' : ''}${text}`}`;

function listItem(person, current, url) {
  const { latest } = person;
  return h('li', {},
    h('a', { href: url, 'data-nav': true, 'aria-current': current ? 'true' : false },
      faceOf(person.party),
      h('span', { class: 'lines' },
        h('span', { class: 'line' }, h('strong', { class: 'clip' }, nameOf(person.party)), h('small', {}, shortDate(latest.at))),
        h('span', { class: `line preview ${latest.status === 'missed' ? 'missed' : ''}` },
          icon(CHANNEL[latest.kind].symbol), h('small', { class: 'clip' }, previewOf(latest))))));
}

/* One person's timeline */

/** The messages and calls, as bubbles: the user's on the right, everyone else's on the left. */
function bubbles(data, who, channel) {
  const me = byId(state.setup.me);
  const byConversation = new Map(data.conversations.map((c) => [c.id, c]));
  const mixed = !channel && new Set(data.messages.map((m) => m.channel)).size > 1;
  const items = [];
  let day = '';
  let speaker = '';
  for (const m of data.messages) {
    if (dayOf(m.at) !== day) {
      day = dayOf(m.at);
      speaker = '';
      items.push(h('li', { class: 'day' }, h('span', {}, day)));
    }
    const conversation = byConversation.get(m.conversationId);
    const group = conversation.parties.length > 1;
    const mine = m.direction === 'out';
    const sender = mine ? null
      : (m.from && conversation.parties.find((p) => p.key === addressKey(m.from))) || conversation.parties[0];
    const said = `${conversation.id}|${mine ? 'me' : sender.key}`;
    // A picture starts each run of messages from one person.
    const first = said !== speaker;
    speaker = said;
    const face = !first ? h('span', { class: 'avatar blank' })
      : mine ? avatar(me ?? { name: 'Me' }, 'small') : faceOf(sender, 'small');
    const meta = h('small', { class: 'meta' },
      time(m.at), mixed ? ` · ${CHANNEL[m.channel].one}` : null);
    const content = m.channel === 'call'
      ? h('div', { class: `bubble call ${m.status === 'missed' ? 'missed' : ''}` },
        icon('phone'), h('span', {}, callName(m), m.duration ? ` · ${lasted(m.duration)}` : null))
      : h('div', { class: `bubble ${m.channel}` },
        m.subject ? h('strong', {}, m.subject) : null,
        h('p', {}, m.body));
    items.push(h('li', { class: `message ${mine ? 'mine' : 'theirs'} ${first ? 'first' : ''}` },
      face,
      h('div', { class: 'stack' },
        group && first ? h('small', { class: 'sender' },
          mine ? null : `${nameOf(sender)} · `,
          `Group with ${conversation.parties.filter((p) => personKey(p) !== who).map(nameOf).join(', ')}`) : null,
        content, meta)));
  }
  return items;
}

/** Gives an address that matched nobody to a contact, in every conversation it is in. */
function linkForm(unknown, url) {
  const input = h('input', {
    list: 'person-names', placeholder: `Who is ${unknown.party.address}?`, 'aria-label': 'Contact', required: true,
    'data-focus': 'link',
  });
  return h('form', {
    class: 'inline-form link-form', autocomplete: 'off',
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const wanted = input.value.trim().toLowerCase();
      const person = state.contacts.find((c) => c.name.toLowerCase() === wanted);
      if (!person) throw new Error('Choose a name from the list.');
      for (const { id } of unknown.conversations) {
        await api(`/conversations/${id}/link`, { method: 'PUT', body: { key: unknown.who, contactId: person.id } });
      }
      linking = null;
      forgetConversations();
      navigate(url({ who: person.id }), { replace: true });
      toast('Linked.');
    }),
  }, input,
  h('button', { type: 'submit', class: 'primary' }, 'Link'),
  h('button', { type: 'button', onclick: () => { linking = null; changed(); } }, 'Cancel'));
}

/** All of one person's channels, each on a tab of its own. */
function channelTabs(person, channel, url) {
  const tab = (kind, label, count) => h('a', {
    href: url({ who: person.who, channel: kind }), 'data-open': true, 'aria-current': channel === kind ? 'page' : false,
  }, label, h('span', { class: 'count' }, String(count)));
  return h('nav', { class: 'subtabs', 'aria-label': 'Channels' },
    tab('', 'All', Object.values(person.counts).reduce((sum, count) => sum + count, 0)),
    CHANNELS.filter((kind) => person.counts[kind]).map((kind) => tab(kind, CHANNEL[kind].label, person.counts[kind])));
}

function threadHeader(person, channel, url) {
  const me = byId(state.setup.me);
  const contact = contactOf(person.party);
  const name = nameOf(person.party);
  const back = url({});
  const addresses = [...person.addresses];
  const dialled = addresses.find((a) => !a.includes('@') && !/[a-z]/i.test(a) && a.replace(/\D/g, '').length >= 6);
  // Groups belong to others too, so they are not deleted with one person's history.
  const own = [...person.conversations].filter((c) => c.parties.length === 1);
  return h('header', {},
    h('a', { href: back, 'data-nav': true, class: 'button icon back', 'aria-label': 'Back to the list' }, icon('back')),
    faceOf(person.party),
    h('div', { class: 'lines' },
      h('h2', {}, contact ? h('a', { href: href('people', { view: 'all', id: contact.id }), 'data-nav': true }, name) : name),
      h('small', {}, addresses.join(', '), me ? ` · You are ${me.name}` : null),
      contact ? null : h('small', {}, 'Not in your contacts. ',
        h('button', { type: 'button', class: 'link', onclick: () => { linking = person.who; changed(); } }, 'Link'))),
    dialled ? h('a', {
      href: `tel:${dialled.replace(/[^\d+]/g, '')}`, class: 'button icon', title: 'Call', 'aria-label': 'Call',
    }, icon('phone')) : null,
    own.length ? h('button', {
      type: 'button', class: 'icon', title: 'Delete history', 'aria-label': 'Delete history',
      onclick: attempt(async () => {
        if (!confirm(`Delete your history with ${name} on every channel? Group conversations are kept.`)) return;
        for (const conversation of own) await api(`/conversations/${conversation.id}`, { method: 'DELETE' });
        forgetConversations();
        navigate(back, { replace: true });
        toast('Deleted.');
      }),
    }, icon('trash')) : null,
    !contact && linking === person.who ? linkForm(person, url) : null,    channelTabs(person, channel, url));
}

function threadPane(person, who, channel, url) {
  const pane = (...children) => h('section', { class: 'thread' }, children);
  if (!who) return pane(h('p', { class: 'empty' }, 'Choose a person.'));
  if (!person) {
    const name = byId(who)?.name ?? 'this person';
    return pane(h('p', { class: 'empty' }, conversations ? `No conversations with ${name} yet.` : 'Loading…'));
  }
  const opened = loadThread(who, channel);
  const { data } = opened;
  if (!data) return pane(threadHeader(person, channel, url), h('p', { class: 'empty' }, opened.error ?? 'Loading…'));

  const earlier = data.before ? h('li', { class: 'day' }, h('button', {
    type: 'button',
    onclick: attempt(async () => {
      const more = await api(timelinePath(who, channel, data.before));
      data.messages = [...more.messages, ...data.messages];
      data.before = more.before;
      changed();
    }),
  }, 'Show earlier')) : null;
  const scroller = h('ol', {
    class: 'messages',
    onscroll: () => fromBottom.set(opened.key, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
  }, earlier, bubbles(data, who, channel));
  // Once it is on the page.
  queueMicrotask(() => { scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - (fromBottom.get(opened.key) ?? 0); });
  return pane(threadHeader(person, channel, url), scroller);
}

/* One contact's tab */

function entry(m, conversation, contactId) {
  const group = conversation.parties.length > 1;
  const mine = m.direction === 'out';
  const sender = (m.from && conversation.parties.find((p) => p.key === addressKey(m.from))) || conversation.parties[0];
  const said = m.channel === 'call'
    ? [callName(m), m.duration ? lasted(m.duration) : null].filter(Boolean).join(' · ')
    : `${mine ? 'You: ' : group ? `${nameOf(sender)}: ` : ''}${m.body}`;
  return h('li', { class: m.status === 'missed' ? 'missed' : false },
    icon(CHANNEL[m.channel].symbol),
    h('div', { class: 'lines' },
      h('strong', {}, `${CHANNEL[m.channel].one} · ${dayOf(m.at)}, ${time(m.at)}`),
      m.subject ? h('p', {}, m.subject) : null,
      h('p', { class: 'said' }, said),
      group ? h('small', {},
        `Group with ${conversation.parties.filter((p) => personKey(p) !== contactId).map(nameOf).join(', ')}`) : null));
}

/** Everything said with one contact, the latest first. */
export function contactInteractions(contactId) {
  const list = h('ol', { class: 'timeline' });
  const status = h('p', { class: 'empty' }, 'Loading…');
  let before = '';
  const read = async () => {
    const data = await api(timelinePath(contactId, '', before));
    const byConversation = new Map(data.conversations.map((c) => [c.id, c]));
    list.append(...data.messages.reverse().map((m) => entry(m, byConversation.get(m.conversationId), contactId)));
    before = data.before;
    earlier.hidden = !before;
    status.textContent = 'No texts, calls, emails or chats yet.';
    status.hidden = Boolean(list.children.length);
  };
  const earlier = h('button', { type: 'button', hidden: true, onclick: attempt(read) }, 'Show earlier');
  read().catch((error) => { status.textContent = error.message; });
  return h('div', {}, list, status, earlier);
}

export function interactionsPage(params) {
  const channel = CHANNELS.includes(params.get('channel')) ? params.get('channel') : '';
  const unlinked = params.get('show') === 'unlinked';
  const words = (params.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const url = (changes) => href('interactions', { show: unlinked ? 'unlinked' : '', q: route().params.get('q'), ...changes });
  if (!conversations) loadList();

  const everyone = peopleOf(conversations ?? []);
  const strangers = everyone.filter((p) => !contactOf(p.party));
  const found = (unlinked ? strangers : everyone).filter((p) => {
    const text = [nameOf(p.party), ...p.addresses, previewOf(p.latest)].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const chosen = params.get('who') ?? '';
  // A wide screen has room to show the latest one straight away.
  const who = chosen || (matchMedia('(min-width: 761px)').matches ? found[0]?.who : '') || '';

  document.querySelector('#person-names').replaceChildren(...state.contacts.map((c) => h('option', { value: c.name })));

  const list = h('ul', { class: 'conversations', onscroll: () => { listTop = list.scrollTop; } },
    found.map((p) => listItem(p, p.who === who, url({ who: p.who }))));
  queueMicrotask(() => { list.scrollTop = listTop; });

  const content = conversations && !everyone.length && !chosen
    ? h('div', { class: 'empty' },
      h('p', {}, 'No conversations yet.'),
      h('button', { type: 'button', class: 'primary', onclick: openImport }, 'Import texts and calls'))
    : h('div', { class: `messenger ${chosen ? 'open' : ''}` },
      h('div', { class: 'list-pane' },
        state.setup.me && byId(state.setup.me) ? null : h('p', { class: 'aside' }, 'Which contact is you? ',
          h('a', { href: href('settings', { tab: 'profile' }), 'data-nav': true }, 'Set your profile')),
        conversations && !found.length ? h('p', { class: 'empty' }, 'Nobody matches.') : null,
        conversations ? list : h('p', { class: 'empty' }, 'Loading…')),
      threadPane(everyone.find((p) => p.who === who), who, channel, url));

  return {
    title: 'Interaction',
    count: conversations ? found.length : null,
    search: 'Search name, number or latest message',
    sidebar: [h('ul', {},
      navItem({ url: href('interactions'), symbol: 'people', label: 'Everyone', current: !unlinked, count: everyone.length }),
      navItem({
        url: href('interactions', { show: 'unlinked' }), symbol: 'name-only', label: 'Not in contacts', current: unlinked,
        count: strangers.length,
      })),
    h('ul', { class: 'sidebar-end' }, navButton('upload', 'Import texts & calls', openImport))],
    add: null,
    layout: null,
    sorts: null,
    bulk: null,
    more: false,
    content,
  };
}
