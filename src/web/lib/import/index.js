import { DuplicateIndex, ValidationError, mergeFields, normalize } from '../contacts.js';
import { parseCsv } from './csv.js';
import { parseVcard } from './vcard.js';

const MAX_CONTACTS = 10000;

function decode(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // Outlook on Windows often saves CSV in the ANSI code page.
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

export function parseContacts(buffer) {
  const content = decode(buffer);
  let parsed;
  try {
    parsed = /^\s*BEGIN:VCARD/i.test(content) ? parseVcard(content) : parseCsv(content);
  } catch (error) {
    throw new ValidationError(`The file could not be read. ${error.message}`);
  }
  if (parsed.length > MAX_CONTACTS) throw new ValidationError(`Import at most ${MAX_CONTACTS} contacts at a time.`);
  const contacts = parsed.filter((c) => c.name).map(normalize);
  return { contacts, unreadable: parsed.length - contacts.length };
}

/**
 * Decides what an import does with each contact.
 * skip leaves duplicates alone, merge adds their new details, and add imports everything.
 */
export function planImport(existing, incoming, mode) {
  const index = new DuplicateIndex(existing);
  const creates = [];
  const updates = new Map();
  const duplicates = [];
  for (const contact of incoming) {
    const match = index.find(contact);
    duplicates.push(match?.name ?? null);
    if (!match || mode === 'add') {
      const created = { ...contact };
      creates.push(created);
      index.add(created);
    } else if (mode === 'merge') {
      if (creates.includes(match)) Object.assign(match, mergeFields(match, contact));
      else if (updates.has(match.id)) updates.get(match.id).push(contact);
      else updates.set(match.id, [contact]);
    }
  }
  return { creates, updates, duplicates };
}
