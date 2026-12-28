import { graphOf, relationLabel } from '../public/relations.js';

const guard = (value) => (/^([=@\t\r]|[+-](?![\d\s().-]*$))/.test(value) ? `'${value}` : value);
const cell = (value) => {
  const text = guard(String(value ?? ''));
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Each person's connections, by name, from either side of the link. */
function relatedNames(contacts) {
  const graph = graphOf(contacts);
  const names = new Map(contacts.map((c) => [c.id, c.name]));
  return (contact) => (graph.get(contact.id) ?? []).map((e) => ({ label: relationLabel(e.type), name: names.get(e.id) }));
}

export function toCsv(contacts) {
  const relatedTo = relatedNames(contacts);
  const related = new Map(contacts.map((c) => [c, relatedTo(c)]));
  const most = (field) => Math.max(1, ...contacts.map((c) => c[field]?.length ?? 0));
  const repeated = [
    ['emails', most('emails'), 'E-mail'],
    ['phones', most('phones'), 'Phone'],
    ['addresses', most('addresses'), 'Address'],
  ];
  const header = ['Name', 'Nickname', 'Relationship', 'How We Met', 'Groups', 'Company', 'Job Title', 'Birthday'];
  for (const [field, count, title] of repeated) {
    const value = field === 'addresses' ? 'Formatted' : 'Value';
    for (let i = 1; i <= count; i++) header.push(`${title} ${i} - Label`, `${title} ${i} - ${value}`);
  }
  const links = most('links');
  for (let i = 1; i <= links; i++) header.push(`Website ${i} - Value`);
  const relations = Math.max(0, ...[...related.values()].map((r) => r.length));
  for (let i = 1; i <= relations; i++) header.push(`Relation ${i} - Label`, `Relation ${i} - Value`);
  header.push('Notes', 'Favorite', 'Keep In Touch Days');

  const rows = contacts.map((c) => {
    const row = [c.name, c.nickname, c.relationship, c.howWeMet, (c.groups ?? []).join(' ::: '), c.company, c.jobTitle, c.birthday];
    for (const [field, count] of repeated) {
      for (let i = 0; i < count; i++) row.push(c[field]?.[i]?.label, c[field]?.[i]?.value);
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

const typeOf = (label) => {
  const type = label.toLowerCase().replace(/[^a-z0-9-]/g, '');
  return type ? `;TYPE=${type === 'mobile' ? 'CELL' : type.toUpperCase()}` : '';
};

export function toVcard(contacts) {
  const relatedTo = relatedNames(contacts);
  return contacts.map((c) => {
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${escape(c.name)}`, `N:;${escape(c.name)};;;`];
    const add = (name, value) => value && lines.push(`${name}:${escape(value)}`);
    add('NICKNAME', c.nickname);
    add('ORG', c.company);
    add('TITLE', c.jobTitle);
    add('BDAY', c.birthday);
    for (const e of c.emails ?? []) add(`EMAIL${typeOf(e.label)}`, e.value);
    for (const p of c.phones ?? []) add(`TEL${typeOf(p.label)}`, p.value);
    for (const a of c.addresses ?? []) lines.push(`ADR${typeOf(a.label)}:;;${escape(a.value)};;;;`);
    for (const link of c.links ?? []) lines.push(`URL:${link}`);
    if (c.groups?.length) lines.push(`CATEGORIES:${c.groups.map(escape).join(',')}`);
    add('X-RELATIONSHIP', c.relationship);
    add('X-HOW-WE-MET', c.howWeMet);
    for (const r of relatedTo(c)) lines.push(`RELATED;TYPE=${r.label.toLowerCase().replace(/\s+/g, '-')};VALUE=text:${escape(r.name)}`);
    add('X-FAVORITE', c.favorite ? '1' : '');
    add('X-KEEP-IN-TOUCH-DAYS', c.keepInTouchDays);
    add('NOTE', c.notes);
    lines.push('END:VCARD');
    return lines.map(fold).join('\r\n');
  }).join('\r\n') + '\r\n';
}
