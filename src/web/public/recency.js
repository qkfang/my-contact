// How lately each person was in touch: by text, call, email or chat, or by what was logged on them.
import { isoDay } from './relations.js';

const PERIODS = [
  { days: 14, short: '2w', label: '2 weeks' },
  { days: 30, short: '1m', label: 'month' },
  { days: 180, short: '6m', label: '6 months' },
  { days: 365, short: '1y', label: 'year' },
];

/** The latest message or call of each contact, in conversations of their own or in groups. */
export function latestMessages(conversations) {
  const latest = new Map();
  for (const { parties, channels } of conversations) {
    for (const [channel, { at }] of Object.entries(channels)) {
      for (const { contactId } of parties) {
        if (contactId && !(latest.get(contactId)?.at >= at)) latest.set(contactId, { at, channel });
      }
    }
  }
  return latest;
}

// The day it was where the user is.
const localDay = (at) => {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
};

/** The last day a person was in touch, the channel unless it was logged by hand, and the period it falls in. */
export function lastTouch(contact, message, today) {
  const sent = message ? localDay(message.at) : -Infinity;
  const logged = contact.lastContactedAt ? isoDay(contact.lastContactedAt) : -Infinity;
  const day = Math.max(sent, logged);
  if (day === -Infinity) return null;
  return {
    day,
    channel: sent >= logged ? message.channel : '',
    period: PERIODS.find((p) => today - day <= p.days) ?? null,
  };
}
