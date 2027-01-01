// The Interaction tab: conversations by text, call, email and chat, with the people who took part.
import { navButton, navItem } from './grid.js';
import { openImport, onImported } from './message-import.js';
import { CHANNELS, addressKey } from './messaging.js';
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
// The conversation on screen, with its messages once they have arrived.
let thread = null;
// The party being linked to a contact.
let linking = null;
let listTop = 0;
// How far each thread is scrolled up from its latest message.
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
    return [];
  }).then((found) => {
    if (loading !== request) return;
    conversations = found;
    loading = null;
    changed();
  });
}

const threadPath = (id, channel, before = '') => `/conversations/${id}?${new URLSearchParams({ channel, before })}`;

function loadThread(id, channel) {
  const key = `${id}|${channel}`;
  if (thread?.key !== key) {
    const opened = thread = { key, data: null };
    linking = null;
    api(threadPath(id, channel)).then((data) => { opened.data = data; }, (error) => { opened.error = error.message; })
      .then(() => { if (thread === opened) changed(); });
  }
  return thread;
}

/* What is shown of a party, a time and a call */

const contactOf = (party) => (party.contactId ? byId(party.contactId) : null);
const nameOf = (party) => contactOf(party)?.name ?? party.name;
const titleOf = (conversation) => conversation.parties.map(nameOf).join(', ');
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

/** The channel to preview: the one shown, or else the latest. */
const latestOf = (conversation, channel) => (channel ? [channel, conversation.channels[channel]]
  : Object.entries(conversation.channels).sort((a, b) => b[1].at.localeCompare(a[1].at))[0]);

/* The list of conversations */

function listItem(conversation, channel, current, url) {
  const [kind, last] = latestOf(conversation, channel);
  const preview = kind === 'call' ? callName(last) : `${last.direction === 'out' ? 'You: ' : ''}${last.text}`;
  return h('li', {},
    h('a', { href: url, 'data-nav': true, 'aria-current': current ? 'true' : false },
      faceOf(conversation.parties[0]),
      h('span', { class: 'lines' },
        h('span', { class: 'line' }, h('strong', { class: 'clip' }, titleOf(conversation)), h('small', {}, shortDate(last.at))),
        h('span', { class: `line preview ${last.status === 'missed' ? 'missed' : ''}` },
          icon(CHANNEL[kind].symbol), h('small', { class: 'clip' }, preview)))));
}

/* One conversation */

/** The messages and calls, as bubbles: the user's on the right, everyone else's on the left. */
function bubbles(data, channel) {
  const me = byId(state.setup.me);
  const group = data.parties.length > 1;
  const byKey = new Map(data.parties.map((p) => [p.key, p]));
  const mixed = !channel && Object.keys(data.channels).length > 1;
  const items = [];
  let day = '';
  let speaker = '';
  for (const m of data.messages) {
    if (dayOf(m.at) !== day) {
      day = dayOf(m.at);
      speaker = '';
      items.push(h('li', { class: 'day' }, h('span', {}, day)));
    }
    const mine = m.direction === 'out';
    const sender = mine ? null : (m.from && byKey.get(addressKey(m.from))) || data.parties[0];
    const who = mine ? 'me' : sender.key;
    // A picture starts each run of messages from one person.
    const first = who !== speaker;
    speaker = who;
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
        group && !mine && first ? h('small', { class: 'sender' }, nameOf(sender)) : null,
        content, meta)));
  }
  return items;
}

function linkForm(conversation, party) {
  const input = h('input', {
    list: 'person-names', placeholder: `Who is ${party.address}?`, 'aria-label': 'Contact', required: true, 'data-focus': 'link',
  });
  return h('form', {
    class: 'inline-form link-form', autocomplete: 'off',
    onsubmit: attempt(async (event) => {
      event.preventDefault();
      const wanted = input.value.trim().toLowerCase();
      const person = state.contacts.find((c) => c.name.toLowerCase() === wanted);
      if (!person) throw new Error('Choose a name from the list.');
      await api(`/conversations/${conversation.id}/link`, { method: 'PUT', body: { key: party.key, contactId: person.id } });
      linking = null;
      forgetConversations();
      changed();
      toast('Linked.');
    }),
  }, input,
  h('button', { type: 'submit', class: 'primary' }, 'Link'),
  h('button', { type: 'button', onclick: () => { linking = null; changed(); } }, 'Cancel'));
}

function threadHeader(data, back) {
  const me = byId(state.setup.me);
  const party = data.parties.find((p) => p.key === linking);
  const single = data.parties.length === 1 ? data.parties[0] : null;
  const number = single && !single.address.includes('@') && /\d{6}/.test(single.address.replace(/\D/g, ''))
    ? single.address.replace(/[^\d+]/g, '') : '';
  return h('header', {},
    h('a', { href: back, 'data-nav': true, class: 'button icon back', 'aria-label': 'Back to the list' }, icon('back')),
    h('div', { class: 'faces' }, data.parties.slice(0, 3).map((p) => faceOf(p))),
    h('div', { class: 'lines' },
      h('h2', {}, data.parties.map((p, i) => [
        i ? ', ' : null,
        contactOf(p) ? h('a', { href: href('people', { view: 'all', id: p.contactId }), 'data-nav': true }, nameOf(p)) : nameOf(p),
      ])),
      h('small', {}, data.parties.map((p) => p.address).join(', '), me ? ` · You are ${me.name}` : null),
      data.parties.filter((p) => !contactOf(p)).map((p) => h('small', {}, `${p.address} is not linked to a contact. `,
        h('button', { type: 'button', class: 'link', onclick: () => { linking = p.key; changed(); } }, 'Link')))),
    number ? h('a', { href: `tel:${number}`, class: 'button icon', title: 'Call', 'aria-label': 'Call' }, icon('phone')) : null,
    h('button', {
      type: 'button', class: 'icon', title: 'Delete conversation', 'aria-label': 'Delete conversation',
      onclick: attempt(async () => {
        if (!confirm(`Delete the conversation with ${titleOf(data)}, on every channel?`)) return;
        await api(`/conversations/${data.id}`, { method: 'DELETE' });
        forgetConversations();
        navigate(back, { replace: true });
        toast('Deleted.');
      }),
    }, icon('trash')),
    party ? linkForm(data, party) : null);
}

function threadPane(id, channel, back) {
  if (!id) return h('section', { class: 'thread' }, h('p', { class: 'empty' }, 'Choose a conversation.'));
  const opened = loadThread(id, channel);
  const { data } = opened;
  if (!data) return h('section', { class: 'thread' }, h('p', { class: 'empty' }, opened.error ?? 'Loading…'));

  const earlier = data.before ? h('li', { class: 'day' }, h('button', {
    type: 'button',
    onclick: attempt(async () => {
      const more = await api(threadPath(id, channel, data.before));
      data.messages = [...more.messages, ...data.messages];
      data.before = more.before;
      changed();
    }),
  }, 'Show earlier')) : null;
  const scroller = h('ol', {
    class: 'messages',
    onscroll: () => fromBottom.set(opened.key, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
  }, earlier, bubbles(data, channel));
  // Once it is on the page.
  queueMicrotask(() => { scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - (fromBottom.get(opened.key) ?? 0); });
  return h('section', { class: 'thread' }, threadHeader(data, back), scroller);
}

export function interactionsPage(params) {
  const channel = CHANNELS.includes(params.get('channel')) ? params.get('channel') : '';
  const person = params.get('person') ?? '';
  const query = params.get('q') ?? '';
  const url = (changes) => href('interactions', { channel, person, q: route().params.get('q'), ...changes });
  if (!conversations) loadList();

  const all = (conversations ?? []).filter((c) => !person || c.parties.some((p) => p.contactId === person));
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = all.filter((c) => {
    const text = [titleOf(c), ...c.parties.map((p) => p.address), ...Object.values(c.channels).map((last) => last.text)]
      .join(' ').toLowerCase();
    return (!channel || c.channels[channel]) && words.every((w) => text.includes(w));
  });
  const chosen = params.get('c') ?? '';
  // A wide screen has room to show the latest one straight away.
  const id = chosen || (matchMedia('(min-width: 761px)').matches ? found[0]?.id : '') || '';

  document.querySelector('#person-names').replaceChildren(...state.contacts.map((c) => h('option', { value: c.name })));

  const list = h('ul', { class: 'conversations', onscroll: () => { listTop = list.scrollTop; } },
    found.map((c) => listItem(c, channel, c.id === id, url({ c: c.id }))));
  queueMicrotask(() => { list.scrollTop = listTop; });

  const content = conversations && !all.length
    ? h('div', { class: 'empty' },
      h('p', {}, person ? 'No conversations with this person yet.' : 'No conversations yet.'),
      h('button', { type: 'button', class: 'primary', onclick: openImport }, 'Import texts and calls'))
    : h('div', { class: `messenger ${chosen ? 'open' : ''}` },
      h('div', { class: 'list-pane' },
        state.setup.me && byId(state.setup.me) ? null : h('p', { class: 'aside' }, 'Which contact is you? ',
          h('a', { href: href('settings', { tab: 'profile' }), 'data-nav': true }, 'Set your profile')),
        conversations && !found.length ? h('p', { class: 'empty' }, channel && !words.length
          ? `No ${CHANNEL[channel].label.toLowerCase()} yet.` : 'Nothing matches.') : null,
        conversations ? list : h('p', { class: 'empty' }, 'Loading…')),
      threadPane(found.length ? id : '', channel, url({ c: '' })));

  const who = person ? byId(person)?.name : '';
  return {
    title: who ? `Interaction · ${who}` : 'Interaction',
    count: conversations ? found.length : null,
    search: 'Search name, number or latest message',
    sidebar: [h('ul', {},
      navItem({ url: href('interactions', { person }), symbol: 'all', label: 'All', current: !channel, count: all.length }),
      CHANNELS.map((kind) => navItem({
        url: href('interactions', { channel: kind, person }), symbol: CHANNEL[kind].symbol, label: CHANNEL[kind].label,
        current: channel === kind, count: all.filter((c) => c.channels[kind]).length,
      })),
      person ? navItem({ url: href('interactions', { channel }), symbol: 'close', label: 'Show everyone' }) : null),
    h('ul', { class: 'sidebar-end' }, navButton('upload', 'Import texts & calls', openImport))],
    add: null,
    layout: null,
    sorts: null,
    bulk: null,
    more: false,
    content,
  };
}
