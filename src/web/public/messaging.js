// What the page and the server share about conversations.
import { emailKey, nameKey, phoneKey } from './matching.js';

export const CHANNELS = ['sms', 'call', 'email', 'chat'];
export const CALL_STATUSES = ['answered', 'missed', 'rejected', 'voicemail'];

/** The same however a number or address is written. Senders such as a company name have no number. */
export const addressKey = (address) => (address.includes('@') ? emailKey(address)
  : (!/[a-z]/i.test(address) && phoneKey(address)) || nameKey(address));

/** What tells one conversation from another: who took part. */
export const conversationKey = (parties) => [...new Set(parties.map((p) => addressKey(p.address)))].sort().join('|');

/** Who a party is: their contact, whichever of their numbers was used, or else the address. */
export const personKey = (party) => party.contactId ?? party.key;
