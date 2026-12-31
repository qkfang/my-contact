import { ADDRESS_PARTS, formatAddress } from '../public/addresses.js';
import { emailKey, nameKey, phoneKey } from '../public/matching.js';
import { NAME_PARTS, joinName, splitName, withNameParts } from '../public/names.js';
import { formatPhone, phoneParts } from '../public/phones.js';

export class ValidationError extends Error {
  status = 400;
}

const TEXT_FIELDS = {
  namePrefix: 50, nameSuffix: 50,
  nickname: 100, relationship: 100, howWeMet: 500, company: 200, jobTitle: 200, notes: 20000,
};
// The label of an IM address is its service, and that of a related name is how they are related.
const LABELLED_FIELDS = { emails: 320, phones: 60, addresses: 500, imAddresses: 320, relatedNames: 200 };
/** Fields that a save leaves as they were when it does not mention them. */
export const ADDED_FIELDS = ['namePrefix', 'nameSuffix', 'imAddresses', 'relatedNames'];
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

const itemKeys = {
  emails: (item) => emailKey(item.value),
  phones: (item) => phoneKey(item.value) || item.value,
  addresses: (item) => nameKey(item.value),
  imAddresses: (item) => item.value && nameKey(`${item.label} ${item.value}`),
  relatedNames: (item) => item.value && nameKey(`${item.label} ${item.value}`),
};

function addressParts(item) {
  const found = Object.fromEntries(Object.keys(ADDRESS_PARTS)
    .map((key) => [key, text(item?.[key], 200)]).filter(([, part]) => part));
  // A street that is the whole line says nothing more than the line does.
  if (Object.keys(found).length === 1 && found.street === text(item?.value, LABELLED_FIELDS.addresses)) return {};
  return found;
}

export function labelled(list, field) {
  if (!Array.isArray(list)) return [];
  const seen = new Map();
  for (const item of list) {
    const parts = (field === 'addresses' && addressParts(item)) || (field === 'phones' && phoneParts(item)) || {};
    const written = text(typeof item === 'string' ? item : item?.value, LABELLED_FIELDS[field]);
    // A number that was split is written the same way every time.
    const made = field === 'phones' ? formatPhone(parts) : !written && formatAddress(parts);
    const entry = {
      label: text(item?.label, 40),
      value: (made || written).slice(0, LABELLED_FIELDS[field]),
      ...parts,
      ...(item?.preferred === true && { preferred: true }),
    };
    const key = itemKeys[field](entry);
    if (!key) continue;
    // A repeated value adds only what the first one lacks, such as being the preferred one.
    // The parts of a repeated number are left out, as the one kept may be written differently.
    const { countryCode, areaCode, number, ...more } = entry;
    const kept = seen.get(key);
    seen.set(key, kept ? { ...more, ...kept } : entry);
  }
  // The preferred ones come first, so whatever takes the first one uses them.
  return [...seen.values()].sort((a, b) => Number(Boolean(b.preferred)) - Number(Boolean(a.preferred)))
    .slice(0, MAX_ITEMS);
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

/**
 * The full name and its parts. Whichever side was changed since `previous` fills in the other,
 * and on a new record whichever side is missing is filled in. What is given for both is kept.
 */
function nameFields(input, previous) {
  // A save that mentions no name at all is not given the old one.
  const named = ['name', ...NAME_PARTS].some((key) => input?.[key] !== undefined);
  const before = previous && named ? withNameParts(previous) : null;
  let name = text(input?.name, 200);
  let parts = Object.fromEntries(NAME_PARTS.map((key) => [key, text(input?.[key] ?? before?.[key], 100)]));
  const renamed = before && name !== before.name;
  const reparted = before && NAME_PARTS.some((key) => parts[key] !== before[key]);
  const joined = joinName(parts).slice(0, 200);
  if (joined && (!name || (reparted && !renamed))) name = joined;
  if (!joined || (renamed && !reparted)) parts = splitName(name, text(input?.company, 200));
  return { name, ...parts };
}

/** The fields a person may edit. Everything else on a record is managed by the server. */
export function normalize(input, previous) {
  const contact = nameFields(input, previous);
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
  contact.review = input.review === true;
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
  for (const field of ['namePrefix', 'nameSuffix', 'relationship', 'howWeMet', 'company', 'jobTitle', 'birthday']) {
    merged[field] = target[field] || source[field] || '';
  }
  const nicknames = [target.nickname, source.nickname].flatMap((value) => (value ?? '').split(/[,，]/));
  merged.nickname = textList(nicknames, TEXT_FIELDS.nickname).join(', ').slice(0, TEXT_FIELDS.nickname);
  // A middle name is taken over only from someone with the same first and last names.
  const [kept, other] = [withNameParts(target), withNameParts(source)];
  const sameName = ['firstName', 'lastName'].every((key) => kept[key].toLowerCase() === other[key].toLowerCase());
  if (sameName && !kept.middleName && other.middleName) {
    Object.assign(merged, { firstName: kept.firstName, middleName: other.middleName, lastName: kept.lastName });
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

const wordsOf = (name) => new Set(nameKey(name).split(' '));

/** The fields that merging the others into the first would give, for review before it is done. */
export function suggestMerge([keeper, ...others]) {
  const kept = withNameParts(keeper);
  const merged = others.reduce(mergeFields, kept);
  // A name with every word of the kept one and more is the fuller one, such as "Sam Lee" for "Sam".
  const fuller = others.reduce((best, other) => {
    const words = wordsOf(other.name);
    const current = wordsOf(best.name);
    return words.size > current.size && [...current].every((word) => words.has(word)) ? other : best;
  }, kept);
  if (fuller !== kept) {
    const { name, firstName, middleName, lastName } = withNameParts(fuller);
    Object.assign(merged, { name, firstName, middleName, lastName });
  } else if (merged.middleName !== kept.middleName) {
    merged.name = joinName(merged);
  }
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
    // Records saved before these fields existed have them blank.
    namePrefix: '',
    nameSuffix: '',
    imAddresses: [],
    relatedNames: [],
    ...withNameParts(rest),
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
