// Finds the people who are probably on file more than once. The server compares values the same way.

export const emailKey = (value) => value.trim().toLowerCase();

// The last 9 digits, so that +61 412 345 678 and 0412 345 678 match.
export function phoneKey(value) {
  const digits = value.replace(/\D/g, '');
  return digits.length < 6 ? '' : digits.slice(-9);
}

export const nameKey = (value) => value.toLowerCase().replace(/\s+/g, ' ').trim();

export const REASONS = { name: 'Same name', email: 'Same email', phone: 'Same phone' };

// A number or address under more names than this is a switchboard or a family line, not one person.
const MAX_SHARED_NAMES = 3;

const KEYS = {
  // The first and last names also match someone whose middle name is not recorded.
  name: (c) => [nameKey(c.name), c.firstName && c.lastName ? nameKey(`${c.firstName} ${c.lastName}`) : ''],
  email: (c) => (c.emails ?? []).map((e) => emailKey(e.value)),
  phone: (c) => (c.phones ?? []).map((p) => phoneKey(p.value)),
};

const VALUES = [
  'firstName', 'middleName', 'lastName', 'namePrefix', 'nameSuffix', 'nickname', 'relationship', 'howWeMet', 'company',
  'jobTitle', 'birthday', 'notes', 'keepInTouchDays', 'categoryId', 'folderId', 'photoVersion', 'lastContactedAt',
  'fileCount', 'faceCount',
];
const LISTS = ['phones', 'emails', 'addresses', 'imAddresses', 'relatedNames', 'links', 'groups', 'relations'];

/** How many things are recorded about a person. */
export const completeness = (contact) => VALUES.filter((key) => contact[key]).length
  + LISTS.reduce((sum, key) => sum + (contact[key]?.length ?? 0), 0);

/** The one to keep comes first: the most recorded, then the latest changed. */
const byCompleteness = (a, b) => completeness(b) - completeness(a)
  || String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''));

/**
 * Groups of people who share a name, an email address or a phone number, directly or through
 * someone else in the group.
 */
export function findDuplicates(contacts) {
  const parents = new Map(contacts.map((c) => [c.id, c.id]));
  const rootOf = (id) => {
    while (parents.get(id) !== id) {
      parents.set(id, parents.get(parents.get(id)));
      id = parents.get(id);
    }
    return id;
  };

  const shared = [];
  for (const [reason, keysOf] of Object.entries(KEYS)) {
    const buckets = new Map();
    for (const contact of contacts) {
      for (const key of new Set(keysOf(contact).filter(Boolean))) {
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(contact);
      }
    }
    for (const found of buckets.values()) {
      if (found.length < 2) continue;
      if (reason !== 'name' && new Set(found.map((c) => nameKey(c.name))).size > MAX_SHARED_NAMES) continue;
      for (const other of found.slice(1)) parents.set(rootOf(other.id), rootOf(found[0].id));
      shared.push([reason, found[0].id]);
    }
  }

  const groups = new Map();
  for (const contact of contacts) {
    const root = rootOf(contact.id);
    if (!groups.has(root)) groups.set(root, { contacts: [], reasons: new Set() });
    groups.get(root).contacts.push(contact);
  }
  for (const [reason, id] of shared) groups.get(rootOf(id)).reasons.add(reason);

  return [...groups.values()].filter((g) => g.contacts.length > 1)
    .map((g) => ({
      contacts: g.contacts.sort(byCompleteness),
      reasons: Object.keys(REASONS).filter((r) => g.reasons.has(r)),
    }))
    .sort((a, b) => a.contacts[0].name.localeCompare(b.contacts[0].name));
}
