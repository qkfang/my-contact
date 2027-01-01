// Reads the XML of "SMS Backup & Restore": texts, picture messages and call logs. The files are
// large, so they are read piece by piece.
import { conversationKey } from './messaging.js';

const TAG = /<(sms|mms|call)\s(?:[^>"']|"[^"]*"|'[^']*')*>/g;
const PART = /<(part|addr)\s(?:[^>"']|"[^"]*"|'[^']*')*>/g;
// A carrier's text about a call that was not answered.
const MISSED_CALL = /^\+?\d[\d ]{5,20} called\. No Voicemail message was left\./;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (value) => value.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

function attributes(tag) {
  const found = {};
  for (const [, name, double, single] of tag.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)')/g)) {
    found[name] = decode(double ?? single);
  }
  return found;
}

function partiesOf(address, contactName) {
  const addresses = (address || 'Unknown').split('~');
  const known = !contactName || ['(Unknown)', 'null'].includes(contactName) ? '' : contactName;
  const names = addresses.length > 1 ? known.split(',') : [known];
  return addresses.map((each, i) => ({ address: each, name: names.length === addresses.length ? names[i].trim() : '' }));
}

function textMessage(a) {
  // 1 is received, and 2, 4 and 6 were sent or are waiting to be. Drafts and failures are left out.
  const direction = { 1: 'in', 2: 'out', 4: 'out', 6: 'out' }[a.type];
  if (!direction) return null;
  const common = { at: Number(a.date), direction, parties: partiesOf(a.address, a.contact_name) };
  return direction === 'in' && MISSED_CALL.test(a.body)
    ? { ...common, channel: 'call', status: 'missed' }
    : { ...common, channel: 'sms', body: a.body };
}

function pictureMessage(a, inner) {
  const direction = { 1: 'in', 2: 'out', 4: 'out' }[a.msg_box];
  if (!direction) return null;
  let body = [];
  let attached = false;
  let from = '';
  for (const [tag, kind] of inner.matchAll(PART)) {
    const b = attributes(tag);
    if (kind === 'addr') {
      if (b.type === '137') from = b.address;
    } else if (b.ct === 'text/plain') {
      if (b.text && b.text !== 'null') body.push(b.text);
    } else if (b.ct !== 'application/smil') attached = true;
  }
  return {
    channel: 'sms',
    at: Number(a.date),
    direction,
    parties: partiesOf(a.address, a.contact_name),
    ...(direction === 'in' && from && { from }),
    body: body.join('\n') || (attached ? '[Attachment]' : ''),
  };
}

function call(a) {
  const kinds = { 1: ['in', 'answered'], 2: ['out', 'answered'], 3: ['in', 'missed'], 4: ['in', 'voicemail'], 5: ['in', 'rejected'] };
  if (!kinds[a.type]) return null;
  const [direction, status] = kinds[a.type];
  return {
    channel: 'call', at: Number(a.date), direction, status, duration: Number(a.duration) || 0,
    parties: partiesOf(a.number, a.contact_name),
  };
}

/** The whole messages at the start of `buffer`, and the rest, which needs more of the file. */
export function takeMessages(buffer) {
  const messages = [];
  let at = 0;
  for (;;) {
    TAG.lastIndex = at;
    const match = TAG.exec(buffer);
    if (!match) {
      const open = buffer.lastIndexOf('<');
      return { messages, rest: open >= at ? buffer.slice(open) : '' };
    }
    const [tag, kind] = match;
    let end = TAG.lastIndex;
    let message;
    if (kind === 'mms') {
      const close = tag.endsWith('/>') ? end : buffer.indexOf('</mms>', end);
      if (close < 0) return { messages, rest: buffer.slice(match.index) };
      message = pictureMessage(attributes(tag), buffer.slice(end, close));
      end = close;
    } else {
      message = (kind === 'sms' ? textMessage : call)(attributes(tag));
    }
    if (message && Number.isFinite(message.at)) messages.push(message);
    at = end;
  }
}

/** The messages of the most recent conversations in which the user also wrote or called. */
export function latestThreads(messages, count) {
  const threads = new Map();
  for (const message of messages) {
    const key = conversationKey(message.parties);
    const thread = threads.get(key) ?? { at: 0, replied: false, messages: [] };
    thread.at = Math.max(thread.at, message.at);
    thread.replied ||= message.direction === 'out';
    thread.messages.push(message);
    threads.set(key, thread);
  }
  return [...threads.values()].filter((t) => t.replied).sort((a, b) => b.at - a.at)
    .slice(0, count).flatMap((t) => t.messages);
}
