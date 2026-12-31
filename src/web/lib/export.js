import { ADDRESS_PARTS, formatAddress } from '../public/addresses.js';
import { withNameParts } from '../public/names.js';
import { graphOf, relationLabel } from '../public/relations.js';

const guard = (value) => (/^([=@\t\r]|[+-](?![\d\s().-]*$))/.test(value) ? `'${value}` : value);
const cell = (value) => {
  const text = guard(String(value ?? ''));
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Each person's connections by name, from either side of a link, and the names not on file. */
function relatedNames(contacts) {
  const graph = graphOf(contacts);
  const names = new Map(contacts.map((c) => [c.id, c.name]));
  return (contact) => [
    ...(graph.get(contact.id) ?? []).map((e) => ({ label: relationLabel(e.type), name: names.get(e.id) })),
    ...(contact.relatedNames ?? []).map((r) => ({ label: r.label, name: r.value })),
  ];
}

// Google Contacts names the columns for the parts of an address this way.
const PART_HEADERS = {
  poBox: 'PO Box', extendedAddress: 'Extended Address', street: 'Street', city: 'City', region: 'Region',
  postalCode: 'Postal Code', country: 'Country',
};

export function toCsv(contacts) {
  const relatedTo = relatedNames(contacts);
  const related = new Map(contacts.map((c) => [c, relatedTo(c)]));
  const most = (field, least = 1) => Math.max(least, ...contacts.map((c) => c[field]?.length ?? 0));
  const repeated = [
    ['emails', most('emails'), 'E-mail'],
    ['phones', most('phones'), 'Phone'],
    ['addresses', most('addresses'), 'Address'],
    ['imAddresses', most('imAddresses', 0), 'IM'],
  ];
  // Only the address parts that someone has get a column.
  const partsAt = Array.from({ length: most('addresses') }, (_, i) => Object.keys(ADDRESS_PARTS)
    .filter((part) => contacts.some((c) => c.addresses?.[i]?.[part])));
  const header = ['Name', 'Name Prefix', 'First Name', 'Middle Name', 'Last Name', 'Name Suffix',
    'Nickname', 'Relationship', 'How We Met', 'Groups', 'Company', 'Job Title', 'Birthday'];
  for (const [field, count, title] of repeated) {
    const value = field === 'addresses' ? 'Formatted' : 'Value';
    const label = field === 'imAddresses' ? 'Service' : 'Label';
    for (let i = 1; i <= count; i++) {
      header.push(`${title} ${i} - ${label}`, `${title} ${i} - ${value}`);
      if (field === 'addresses') header.push(...partsAt[i - 1].map((part) => `Address ${i} - ${PART_HEADERS[part]}`));
    }
  }
  const links = most('links');
  for (let i = 1; i <= links; i++) header.push(`Website ${i} - Value`);
  const relations = Math.max(0, ...[...related.values()].map((r) => r.length));
  for (let i = 1; i <= relations; i++) header.push(`Relation ${i} - Label`, `Relation ${i} - Value`);
  header.push('Notes', 'Favorite', 'Keep In Touch Days');

  const rows = contacts.map((c) => {
    const { firstName, middleName, lastName } = withNameParts(c);
    const row = [c.name, c.namePrefix, firstName, middleName, lastName, c.nameSuffix,
      c.nickname, c.relationship, c.howWeMet, (c.groups ?? []).join(' ::: '), c.company, c.jobTitle, c.birthday];
    for (const [field, count] of repeated) {
      for (let i = 0; i < count; i++) {
        const item = c[field]?.[i];
        row.push(item?.preferred ? `* ${item.label}` : item?.label, item?.value);
        if (field === 'addresses') row.push(...partsAt[i].map((part) => item?.[part]));
      }
    }
    for (let i = 0; i < links; i++) row.push(c.links?.[i]);
    for (let i = 0; i < relations; i++) row.push(related.get(c)[i]?.label, related.get(c)[i]?.name);
    row.push(c.notes, c.favorite ? 'yes' : '', c.keepInTouchDays);
    return row;
  });
  // The byte order mark lets Excel read names in any language.
  return `\uFEFF${[header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

const escape = (value) => String(value).replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

function fold(line) {
  let folded = '';
  let length = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (length + size > 74) {
      folded += '\r\n ';
      length = 1;
    }
    folded += char;
    length += size;
  }
  return folded;
}

const typeOf = ({ label, preferred }) => {
  const clean = (word) => word.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const words = String(label ?? '').split(/\s+/);
  const fax = words.at(-1).toLowerCase() === 'fax';
  const type = clean((fax ? words.slice(0, -1) : words).join(''));
  const types = [type === 'mobile' ? 'cell' : type, fax ? 'fax' : '', preferred ? 'pref' : ''];
  return types.filter(Boolean).map((t) => `;TYPE=${t.toUpperCase()}`).join('');
};

export function toVcard(contacts) {
  const relatedTo = relatedNames(contacts);
  return contacts.map((c) => {
    const { firstName, middleName, lastName } = withNameParts(c);
    // Phones show nothing without a given or family name, so a company or the like goes in as the given name.
    const n = firstName || middleName || lastName ? [lastName, firstName, middleName] : ['', c.name, ''];
    n.push(c.namePrefix ?? '', c.nameSuffix ?? '');
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${escape(c.name)}`, `N:${n.map(escape).join(';')}`];
    const add = (name, value) => value && lines.push(`${name}:${escape(value)}`);
    add('NICKNAME', c.nickname);
    add('ORG', c.company);
    add('TITLE', c.jobTitle);
    add('BDAY', c.birthday);
    for (const e of c.emails ?? []) add(`EMAIL${typeOf(e)}`, e.value);
    for (const p of c.phones ?? []) add(`TEL${typeOf(p)}`, p.value);
    (c.addresses ?? []).forEach((a, i) => {
      const named = Object.keys(ADDRESS_PARTS).map((part) => a[part] ?? '');
      const hasParts = named.some(Boolean);
      // A line that the parts do not make up is kept beside them, in the same group.
      const own = hasParts && a.value !== formatAddress(a);
      const group = own ? `item${i + 1}.` : '';
      const components = hasParts ? named : ['', '', a.value, '', '', '', ''];
      lines.push(`${group}ADR${typeOf(a)}:${components.map(escape).join(';')}`);
      if (own) add(`${group}X-FORMATTED-ADDRESS`, a.value);
    });
    for (const im of c.imAddresses ?? []) {
      const service = im.label.replace(/[;:,"]/g, '');
      const scheme = service.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'x-apple';
      const pref = im.preferred ? ';TYPE=PREF' : '';
      add(`IMPP${service && `;X-SERVICE-TYPE="${service}"`}${pref}`, `${scheme}:${im.value}`);
    }
    for (const link of c.links ?? []) lines.push(`URL:${link}`);
    if (c.groups?.length) lines.push(`CATEGORIES:${c.groups.map(escape).join(',')}`);
    add('X-RELATIONSHIP', c.relationship);
    add('X-HOW-WE-MET', c.howWeMet);
    for (const r of relatedTo(c)) {
      const type = r.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
      lines.push(`RELATED;TYPE=${type};VALUE=text:${escape(r.name)}`);
    }
    add('X-FAVORITE', c.favorite ? '1' : '');
    add('X-KEEP-IN-TOUCH-DAYS', c.keepInTouchDays);
    add('NOTE', c.notes);
    lines.push('END:VCARD');
    return lines.map(fold).join('\r\n');
  }).join('\r\n') + '\r\n';
}
