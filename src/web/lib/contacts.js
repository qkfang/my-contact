export class ValidationError extends Error {
  status = 400;
}

const TEXT_FIELDS = { nickname: 100, relationship: 100, howWeMet: 500, company: 200, jobTitle: 200, notes: 20000 };
const LABELLED_FIELDS = { emails: 320, phones: 60, addresses: 500 };
const MAX_ITEMS = 30;
export const MAX_INTERACTIONS = 500;

function text(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).trim().slice(0, max);
}

function uniqueBy(items, key) {
  const seen = new Set();
  return items.filter((item) => {
    const k = key(item);
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const emailKey = (value) => value.trim().toLowerCase();

// The last 9 digits, so that +61 412 345 678 and 0412 345 678 match.
export function phoneKey(value) {
  const digits = value.replace(/\D/g, '');
  return digits.length < 6 ? '' : digits.slice(-9);
}

const nameKey = (value) => value.toLowerCase().replace(/\s+/g, ' ').trim();
const itemKeys = {
  emails: (item) => emailKey(item.value),
  phones: (item) => phoneKey(item.value) || item.value,
  addresses: (item) => nameKey(item.value),
};

function labelled(list, field) {
  if (!Array.isArray(list)) return [];
  const items = list.map((item) => ({
    label: text(item?.label, 40),
    value: text(typeof item === 'string' ? item : item?.value, LABELLED_FIELDS[field]),
  }));
  return uniqueBy(items, itemKeys[field]).slice(0, MAX_ITEMS);
}

export function textList(list, max) {
  if (!Array.isArray(list)) return [];
  return uniqueBy(list.map((item) => text(item, max)), (item) => item.toLowerCase()).slice(0, MAX_ITEMS);
}

export function isValidDate(year, month, day) {
  // 2000 is a leap year, so a birthday without a year may be 29 February.
  const date = new Date(Date.UTC(year || 2000, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Accepts YYYY-MM-DD, or --MM-DD and MM-DD when the year is not known. */
export function birthdayValue(value) {
  const input = text(value, 20);
  if (!input) return '';
  const match = /^(?:(\d{4})-|--)?(\d{1,2})-(\d{1,2})$/.exec(input);
  if (!match || !isValidDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new ValidationError('Birthday must be YYYY-MM-DD, or MM-DD without a year.');
  }
  const [, year, month, day] = match;
  return `${year ?? '-'}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/** The fields a person may edit. Everything else on a record is managed by the server. */
export function normalize(input) {
  const contact = { name: text(input?.name, 200) };
  if (!contact.name) throw new ValidationError('Name is required.');
  for (const [field, max] of Object.entries(TEXT_FIELDS)) contact[field] = text(input[field], max);
  for (const field of Object.keys(LABELLED_FIELDS)) contact[field] = labelled(input[field], field);
  contact.groups = textList(input.groups, 60);
  contact.links = textList(input.links, 500);
  contact.birthday = birthdayValue(input.birthday);
  contact.categoryId = text(input.categoryId, 60) || null;
  contact.folderId = text(input.folderId, 60) || null;
  contact.favorite = input.favorite === true;
  contact.archived = input.archived === true;
  const days = input.keepInTouchDays;
  if (days !== null && days !== undefined && days !== '' && days !== 0) {
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new ValidationError('Keep in touch must be 1 to 3650 days.');
    }
    contact.keepInTouchDays = days;
  } else {
    contact.keepInTouchDays = null;
  }
  return contact;
}

/** Keeps everything in target, and adds what only source has. */
export function mergeFields(target, source) {
  const merged = { ...target };
  for (const field of ['nickname', 'relationship', 'howWeMet', 'company', 'jobTitle', 'birthday']) {
    merged[field] = target[field] || source[field] || '';
  }
  const notes = [target.notes, source.notes].filter(Boolean);
  merged.notes = uniqueBy(notes, (note) => note).join('\n\n').slice(0, TEXT_FIELDS.notes);
  for (const field of Object.keys(LABELLED_FIELDS)) {
    merged[field] = labelled([...(target[field] ?? []), ...(source[field] ?? [])], field);
  }
  merged.groups = textList([...(target.groups ?? []), ...(source.groups ?? [])], 60);
  merged.links = textList([...(target.links ?? []), ...(source.links ?? [])], 500);
  merged.favorite = Boolean(target.favorite || source.favorite);
  for (const field of ['categoryId', 'folderId']) merged[field] = target[field] || source[field] || null;
  merged.keepInTouchDays = target.keepInTouchDays || source.keepInTouchDays || null;
  return merged;
}

const phonesOf = (contact) => (contact.phones ?? []).map((p) => phoneKey(p.value)).filter(Boolean);
const emailsOf = (contact) => (contact.emails ?? []).map((e) => emailKey(e.value));
const hasNoDetails = (contact) => !contact.emails?.length && !contact.phones?.length;

/**
 * Finds the person a new record is probably about: one with the same email address, or the
 * same name and either the same phone number or nothing to tell them apart.
 */
export class DuplicateIndex {
  #emails = new Map();
  #names = new Map();

  constructor(contacts = []) {
    for (const contact of contacts) this.add(contact);
  }

  add(contact) {
    for (const email of emailsOf(contact)) if (!this.#emails.has(email)) this.#emails.set(email, contact);
    const name = nameKey(contact.name);
    if (!this.#names.has(name)) this.#names.set(name, []);
    this.#names.get(name).push(contact);
  }

  find(contact) {
    for (const email of emailsOf(contact)) {
      const match = this.#emails.get(email);
      if (match) return match;
    }
    const phones = new Set(phonesOf(contact));
    return (this.#names.get(nameKey(contact.name)) ?? []).find(
      (other) => hasNoDetails(contact) || hasNoDetails(other) || phonesOf(other).some((p) => phones.has(p)),
    );
  }
}

/** What the list needs. Activity and files are loaded when a person is opened. */
export function summary(record) {
  const { ownerId, interactions = [], files = [], faces = [], relations = [], photo, ...rest } = record;
  for (const key of Object.keys(rest)) if (key.startsWith('_')) delete rest[key];
  return {
    ...rest,
    relations,
    lastContactedAt: interactions.reduce((latest, i) => (i.date > latest ? i.date : latest), ''),
    fileCount: files.length,
    // Face descriptions stay on the server.
    faceCount: faces.length,
    photoVersion: photo?.id ?? '',
  };
}

export function details(record) {
  return {
    ...summary(record),
    interactions: [...(record.interactions ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    files: (record.files ?? []).map(({ blob, ...file }) => file),
  };
}
