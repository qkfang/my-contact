// Conversations: texts, calls, emails and chats, grouped by who took part, and linked to contacts.
import { createHash } from 'node:crypto';
import { ValidationError } from './contacts.js';
import { HttpError } from './service.js';
import { CHANNELS, CALL_STATUSES, addressKey, conversationKey, personKey } from '../public/messaging.js';
import { nameKey } from '../public/matching.js';

export const MAX_BATCH = 1000;
const MAX_PARTIES = 50;

const notFound = () => new HttpError(404, 'Not found.');
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 32);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const cursor = (m) => `${m.at}|${m.id}`;
const byTime = (a, b) => cursor(a).localeCompare(cursor(b));

function check(input, index) {
  const bad = (what) => new ValidationError(`Message ${index + 1}: ${what}`);
  const { channel, direction } = input ?? {};
  if (!CHANNELS.includes(channel)) throw bad(`channel must be one of ${CHANNELS.join(', ')}.`);
  if (!['in', 'out'].includes(direction)) throw bad('direction must be in or out.');
  const at = new Date(input.at);
  if (input.at === undefined || input.at === null || Number.isNaN(at.getTime())) throw bad('at must be a date and time.');
  const parties = (Array.isArray(input.parties) ? input.parties : [])
    .map((p) => ({ address: text(p?.address, 320), name: text(p?.name, 200) }))
    .filter((p) => p.address);
  if (!parties.length || parties.length > MAX_PARTIES) throw bad(`give 1 to ${MAX_PARTIES} other parties.`);
  const duration = Number.isInteger(input.duration) && input.duration > 0 ? input.duration : 0;
  return {
    channel,
    direction,
    at: at.toISOString(),
    parties,
    from: direction === 'in' ? text(input.from, 320) : '',
    body: text(input.body, 20000),
    subject: text(input.subject, 500),
    ...(channel === 'call' && { duration, status: CALL_STATUSES.includes(input.status) ? input.status : 'answered' }),
  };
}

/** The other parties, each once, without the user's own addresses unless nobody else is left. */
function othersOf(parties, own) {
  const unique = [...new Map(parties.map((p) => [addressKey(p.address), { key: addressKey(p.address), ...p }])).values()];
  const others = unique.filter((p) => !own.has(p.key));
  return others.length ? others : unique;
}

/** The last message and the number on each channel, which the list is drawn from. */
function channelsOf(messages) {
  const channels = {};
  for (const m of [...messages].sort(byTime)) {
    channels[m.channel] = {
      count: (channels[m.channel]?.count ?? 0) + 1,
      at: m.at,
      direction: m.direction,
      text: (m.subject || m.body).slice(0, 160),
      ...(m.status && { status: m.status }),
    };
  }
  return channels;
}

const publicMessage = ({ id, conversationId, channel, at, direction, from, body, subject, duration, status }) =>
  ({ id, conversationId, channel, at, direction, from, body, subject, ...(status && { duration, status }) });

/** The latest of the messages that are wanted, oldest first. `before` gives the earlier ones. */
function page(messages, { channel, before, limit = 200 }) {
  const wanted = messages.filter((m) => (!channel || m.channel === channel) && (!before || cursor(m) < before)).sort(byTime);
  const shown = wanted.slice(-limit);
  return { messages: shown.map(publicMessage), before: wanted.length > shown.length ? cursor(shown[0]) : null };
}

export function createMessaging({ store, people, organiser }) {
  /** Finds the contact for a party: the one linked by hand, or else by phone number or email address. */
  const linker = async (ownerId) => {
    const [everyone, { me }] = await Promise.all([people(ownerId), organiser.setup(ownerId)]);
    const byId = new Map(everyone.map((p) => [p.id, p]));
    const byKey = new Map();
    const keysOf = (person) => [...(person.phones ?? []), ...(person.emails ?? []), ...(person.imAddresses ?? [])]
      .map((item) => addressKey(item.value));
    for (const person of everyone) {
      for (const key of new Set(keysOf(person))) byKey.set(key, [...(byKey.get(key) ?? []), person]);
    }
    const owner = byId.get(me);
    const contactOf = (party) => {
      if (byId.has(party.contactId)) return byId.get(party.contactId);
      const found = byKey.get(party.key) ?? [];
      // A shared number goes to whoever has the same name, and otherwise not to the user.
      return found.find((p) => party.name && nameKey(p.name) === nameKey(party.name))
        ?? found.find((p) => p.id !== me) ?? found[0];
    };
    return {
      byId,
      own: new Set(owner ? keysOf(owner) : []),
      view: ({ id, parties, channels, lastAt }) => ({
        id,
        lastAt,
        channels,
        parties: parties.map((party) => {
          const contact = contactOf(party);
          return {
            key: party.key,
            address: party.address,
            name: contact?.name ?? (party.name || party.address),
            contactId: contact?.id ?? null,
            photoVersion: contact?.photo?.id ?? '',
          };
        }),
      }),
    };
  };

  const record = async (ownerId, id) => {
    const found = typeof id === 'string' && (await store.get(ownerId, id));
    if (!found || found.kind !== 'conversation') throw notFound();
    return found;
  };

  /** Saves the messages of one conversation, and says how many were new. */
  const addTo = async (ownerId, id, parties, messages) => {
    let added = 0;
    for (let i = 0; i < messages.length; i += 8) {
      const results = await Promise.all(messages.slice(i, i + 8).map((m) => {
        const key = [id, m.channel, m.at, m.direction, m.from, m.subject, m.body].join('\n');
        const { parties: _, ...fields } = m;
        return store.add({ id: `m-${hash(key)}`, ownerId, kind: 'message', conversationId: id, ...fields });
      }));
      added += results.filter(Boolean).length;
    }

    const channels = channelsOf(await store.list(ownerId, { conversationId: id }));
    const summary = { channels, lastAt: Object.values(channels).map((c) => c.at).sort().at(-1) };
    const merged = (current) => ({
      ...current,
      ...summary,
      parties: parties.map((p) => {
        const before = current.parties.find((other) => other.key === p.key);
        return { ...p, ...before, name: before?.name || p.name };
      }),
    });
    const conversation = { id, ownerId, kind: 'conversation', parties, ...summary };
    if (!(await store.add(conversation))) await store.update(ownerId, id, merged);
    return added;
  };

  return {
    /** Messages already saved are skipped, so a backup can be imported again. */
    async import(ownerId, input) {
      if (!Array.isArray(input) || !input.length || input.length > MAX_BATCH) {
        throw new ValidationError(`Send 1 to ${MAX_BATCH} messages.`);
      }
      const messages = input.map(check);
      const { own } = await linker(ownerId);
      const groups = new Map();
      for (const message of messages) {
        const parties = othersOf(message.parties, own);
        const id = `c-${hash(conversationKey(parties))}`;
        const group = groups.get(id) ?? { parties: new Map(), messages: [] };
        for (const p of parties) if (!group.parties.get(p.key)?.name) group.parties.set(p.key, p);
        group.messages.push(message);
        groups.set(id, group);
      }
      let added = 0;
      for (const [id, group] of groups) added += await addTo(ownerId, id, [...group.parties.values()], group.messages);
      return { added, skipped: messages.length - added, conversations: groups.size };
    },

    /** The latest first. */
    async list(ownerId, { contactId, channel, query, limit } = {}) {
      const [found, { view }] = await Promise.all([store.list(ownerId, { kind: 'conversation' }), linker(ownerId)]);
      const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      return found.map(view)
        .filter((c) => (!contactId || c.parties.some((p) => p.contactId === contactId))
          && (!channel || c.channels[channel])
          && words.every((w) => c.parties.map((p) => `${p.name} ${p.address}`).join(' ').toLowerCase().includes(w)))
        .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
        .slice(0, limit);
    },

    /** One conversation with its latest messages. */
    async get(ownerId, id, options = {}) {
      const conversation = await record(ownerId, id);
      const [all, { view }] = await Promise.all([store.list(ownerId, { conversationId: id }), linker(ownerId)]);
      return { ...view(conversation), ...page(all, options) };
    },

    /** Everything with one person: their own conversations and the groups they are in. */
    async timeline(ownerId, who, options = {}) {
      const conversations = (await this.list(ownerId)).filter((c) => c.parties.some((p) => personKey(p) === who));
      const messages = await Promise.all(conversations.map((c) => store.list(ownerId, { conversationId: c.id })));
      return { conversations, ...page(messages.flat(), options) };
    },

    /** Links a party to a contact by hand. A blank contact goes back to matching by address. */
    async link(ownerId, id, key, contactId) {
      const conversation = await record(ownerId, id);
      if (!conversation.parties.some((p) => p.key === key)) throw notFound();
      const { byId, view } = await linker(ownerId);
      if (contactId && !byId.has(contactId)) throw new HttpError(404, 'That person no longer exists.');
      return view(await store.update(ownerId, id, (current) => ({
        ...current,
        parties: current.parties.map(({ contactId: old, ...p }) => {
          const chosen = p.key === key ? contactId : old;
          return chosen ? { ...p, contactId: chosen } : p;
        }),
      })));
    },

    async remove(ownerId, id) {
      await record(ownerId, id);
      const messages = await store.list(ownerId, { conversationId: id });
      for (let i = 0; i < messages.length; i += 8) {
        await Promise.all(messages.slice(i, i + 8).map((m) => store.remove(ownerId, m.id)));
      }
      await store.remove(ownerId, id);
    },

    async profile(ownerId) {
      const [everyone, { me }] = await Promise.all([people(ownerId), organiser.setup(ownerId)]);
      const person = everyone.find((p) => p.id === me);
      return { contactId: person?.id ?? null, name: person?.name ?? null };
    },
    async setProfile(ownerId, contactId) {
      await organiser.setMe(ownerId, contactId);
      return this.profile(ownerId);
    },
  };
}
