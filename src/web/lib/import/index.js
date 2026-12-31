import { readSheet } from 'read-excel-file/node';
import { DuplicateIndex, ValidationError, mergeFields, normalize } from '../contacts.js';
import { parseCsv, parseRows } from './csv.js';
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

export async function parseContacts(buffer) {
  let parsed;
  try {
    // Excel workbooks are zip files.
    if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
      parsed = parseRows(await readWorkbook(buffer));
    } else {
      const content = decode(buffer);
      parsed = /^\s*BEGIN:VCARD/i.test(content) ? { contacts: parseVcard(content) } : parseCsv(content);
    }
  } catch (error) {
    throw new ValidationError(`The file could not be read. ${error.message}`);
  }
  const { contacts: found, columns = [], ignored = [] } = parsed;
  if (found.length > MAX_CONTACTS) throw new ValidationError(`Import at most ${MAX_CONTACTS} contacts at a time.`);
  const contacts = found.filter((c) => c.name)
    .map((c) => ({ ...normalize(c), related: c.related ?? [], ...(c.photo && { photo: c.photo }) }));
  return { contacts, unreadable: found.length - contacts.length, columns, ignored };
}

/** The first sheet, as text the way a CSV file would have it. */
async function readWorkbook(buffer) {
  const rows = await readSheet(buffer);
  return rows.map((row) => row.map((cell) => {
    if (cell instanceof Date) return cell.toISOString().slice(0, 10);
    return cell === null || cell === undefined ? '' : String(cell);
  }));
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
  // The record each incoming contact ends up as: one on file, or one about to be created.
  const targets = [];
  for (const contact of incoming) {
    const match = index.find(contact);
    duplicates.push(match?.name ?? null);
    if (!match || mode === 'add') {
      const created = { ...contact };
      creates.push(created);
      targets.push(created);
      index.add(created);
    } else {
      targets.push(match);
      if (mode !== 'merge') continue;
      if (creates.includes(match)) {
        match.related = [...(match.related ?? []), ...(contact.related ?? [])];
        Object.assign(match, mergeFields(match, contact));
        if (contact.photo) match.photo ??= contact.photo;
      } else if (updates.has(match.id)) updates.get(match.id).push(contact);
      else updates.set(match.id, [contact]);
    }
  }
  return { creates, updates, duplicates, targets };
}
