import { parse } from 'csv-parse/sync';
import { isValidDate } from '../contacts.js';
import { joinName } from '../../public/names.js';
import { relationType } from '../../public/relations.js';

// Covers Google Contacts, Outlook, LinkedIn, this app's export and hand-made sheets.
const SINGLE = {
  name: ['name', 'full name', 'display name', 'formatted name', 'contact name', '姓名'],
  first: ['first name', 'given name', 'firstname'],
  middle: ['middle name', 'additional name'],
  last: ['last name', 'family name', 'surname', 'lastname'],
  namePrefix: ['name prefix', 'prefix', 'honorific prefix'],
  nameSuffix: ['name suffix', 'suffix', 'honorific suffix'],
  nickname: ['nickname', 'nick name'],
  relationship: ['relationship'],
  howWeMet: ['how we met', 'met', 'met at', 'how i know them'],
  company: ['company', 'company name', 'organization', 'organisation', 'organization name', 'organization 1 name'],
  jobTitle: ['job title', 'organization title', 'organization 1 title', 'position', 'role'],
  birthday: ['birthday', 'date of birth', 'birth date', 'dob'],
  notes: ['notes', 'note', 'comments', 'description'],
  favorite: ['favorite', 'favourite'],
  keepInTouchDays: ['keep in touch days'],
};
const GROUPS = ['group membership', 'labels', 'categories', 'group', 'groups', 'tags'];
const RELATIONS = ['relationships', 'related people', 'related', 'connections'];
const LINKS = ['web page', 'website', 'url', 'profile url', 'personal web page'];
// The columns for one part of an address, in the order they make up a line, and the field each goes in.
const PART_COLUMNS = {
  'po box': 'poBox', 'extended address': 'extendedAddress',
  street: 'street', 'street 2': 'street', 'street 3': 'street',
  city: 'city', state: 'region', region: 'region', 'postal code': 'postalCode',
  'country region': 'country', country: 'country',
};
const PART_ORDER = Object.keys(PART_COLUMNS);

const clean = (header) => header.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const split = (value, separator = ':::') => value.split(separator).map((v) => v.trim()).filter(Boolean);
const isEmail = (h) => /^(primary |secondary |work |home |personal |other )?e ?mail( \d+)?( value| address)?$/.test(h);
const isPhone = (h) =>
  /^([a-z ]+ )?(phone|mobile|cell|telephone)( \d+)?( number| value)?$/.test(h) && !h.includes('fax');

function columns(header) {
  const names = header.map(clean);
  const find = (wanted) => names.findIndex((n) => wanted.includes(n));
  const map = {
    emails: [], phones: [], addresses: [], numbered: {}, structured: {}, ims: [], groups: [], links: [], relations: [],
  };
  const used = new Set();
  for (const [field, wanted] of Object.entries(SINGLE)) {
    map[field] = find(wanted);
    if (map[field] >= 0) used.add(map[field]);
  }

  names.forEach((name, index) => {
    const labelFor = () => {
      const stem = name.replace(/ (value|formatted)$/, '');
      if (stem !== name) {
        const labelIndex = find([`${stem} label`, `${stem} type`]);
        used.add(labelIndex);
        return { index, labelIndex, label: '' };
      }
      const label = name.replace(/\b(e mail|email|phone|mobile|cell|telephone|address|number|\d+)\b/g, '').trim();
      return { index, labelIndex: -1, label: label || (/mobile|cell/.test(name) ? 'mobile' : '') };
    };
    const part = /^(home|business|other) (.+)$/.exec(name);
    const relation = /^relation (\d+)( value)?$/.exec(name);
    const address = /^address (\d+) (.+)$/.exec(name);
    const im = /^im (\d+) value$/.exec(name);
    if (isEmail(name)) map.emails.push(labelFor());
    else if (isPhone(name)) map.phones.push(labelFor());
    else if (['address', 'home address', 'work address'].includes(name)) map.addresses.push(labelFor());
    else if (address && (address[2] === 'formatted' || Object.hasOwn(PART_COLUMNS, address[2]))) {
      const entry = (map.numbered[address[1]] ??= { formatted: -1, labelIndex: -1, parts: [] });
      entry.labelIndex = find([`address ${address[1]} label`, `address ${address[1]} type`]);
      used.add(entry.labelIndex);
      if (address[2] === 'formatted') entry.formatted = index;
      else entry.parts.push({ index, part: address[2] });
    } else if (part && Object.hasOwn(PART_COLUMNS, part[2])) {
      (map.structured[part[1]] ??= []).push({ index, part: part[2] });
    } else if (im) {
      const labelIndex = find([`im ${im[1]} service`, `im ${im[1]} label`, `im ${im[1]} type`]);
      used.add(labelIndex);
      map.ims.push({ index, labelIndex, label: '' });
    } else if (GROUPS.includes(name)) map.groups.push(index);
    else if (RELATIONS.includes(name)) map.relations.push({ index });
    else if (relation) {
      const labelIndex = find([`relation ${relation[1]} label`, `relation ${relation[1]} type`]);
      used.add(labelIndex);
      map.relations.push({ index, labelIndex });
    } else if (LINKS.includes(name) || /^website \d+ value$/.test(name)) map.links.push(index);
    else return;
    used.add(index);
  });
  const title = (i) => header[i].trim();
  map.used = header.map((_, i) => i).filter((i) => used.has(i) && title(i)).map(title);
  map.ignored = header.map((_, i) => i).filter((i) => !used.has(i) && title(i)).map(title);
  return map;
}

/** A named relation. A label that is no known type is kept as written. */
export function relatedPerson(label, name) {
  const type = relationType(label);
  const written = label.toLowerCase().replace(/[-_\s]+/g, ' ').trim();
  return { type, name, ...(type === 'other' && !['', 'other', 'connected'].includes(written) && { label: written }) };
}

/** "spouse: Sam Lee" from this app's sheet, or a name with its type in a column of its own. */
function relatedPeople(value, label) {
  const names = split(value);
  const labels = split(label);
  return names.map((entry, i) => {
    const match = !labels.length && /^([^:]+):\s*(.+)$/.exec(entry);
    return match
      ? relatedPerson(match[1], match[2].trim())
      : relatedPerson((labels[i] ?? labels[0] ?? '').replace(/^\* /, ''), entry);
  });
}

/** The full name and the parts the file has. Parts it lacks are worked out when the contact is saved. */
export function nameFrom({ name, first = '', middle = '', last = '', fallback }) {
  const parts = { firstName: first, middleName: middle, lastName: last };
  return { name: name || joinName(parts) || fallback.find(Boolean) || '', ...parts };
}

// Whether 03/04/1990 means 3 April or 4 March depends on who exported it, so look at the whole file.
function dayComesFirst(values) {
  for (const value of values) {
    const match = /^(\d{1,2})[/.](\d{1,2})[/.]/.exec(value);
    if (match && Number(match[1]) > 12) return true;
    if (match && Number(match[2]) > 12) return false;
  }
  return true;
}

export function parseDate(value, dayFirst = true) {
  const input = value.trim();
  let year, month, day, match;
  if ((match = /^(\d{4}|-)-?(\d{2})-?(\d{2})(T.*)?$/.exec(input))) {
    [, year, month, day] = match;
  } else if ((match = /^(\d{1,2})-(\d{1,2})$/.exec(input))) {
    [, month, day] = match;
  } else if ((match = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(input))) {
    [, day, month, year] = match;
    if (!dayFirst) [day, month] = [month, day];
  } else if ((match = /^(\d{1,2})[ -]([A-Za-z]{3,})[ -,]*(\d{4})?$/.exec(input))) {
    [, day, month, year] = match;
  } else if ((match = /^([A-Za-z]{3,})[ -](\d{1,2})(?:[ ,-]+(\d{4}))?$/.exec(input))) {
    [, month, day, year] = match;
  } else {
    return '';
  }
  if (/[A-Za-z]/.test(month)) {
    month = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(month.slice(0, 3).toLowerCase()) / 3 + 1;
  }
  const [y, m, d] = [year === '-' ? 0 : Number(year ?? 0), Number(month), Number(day)];
  if (!Number.isInteger(m) || m < 1 || !isValidDate(y, m, d)) return '';
  return `${y ? String(y).padStart(4, '0') : '-'}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function delimiterOf(content) {
  const line = content.split(/\r?\n/, 20).find((l) => /name|mail|phone|姓名/i.test(l)) ?? '';
  const count = (d) => line.split(d).length;
  return [';', '\t'].reduce((best, d) => (count(d) > count(best) ? d : best), ',');
}

export function parseCsv(content) {
  return parseRows(parse(content, {
    delimiter: delimiterOf(content),
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
  }));
}

/** Contacts from rows of text, with the header row somewhere near the top. */
export function parseRows(rows) {
  // LinkedIn puts a few lines of notes above the header.
  const headerAt = rows.slice(0, 10).findIndex((row) => {
    const map = columns(row);
    return row.length > 1 && (map.name >= 0 || map.first >= 0 || map.emails.length || map.phones.length);
  });
  if (headerAt < 0) throw new Error('No name, email or phone column was found in the first rows.');

  const map = columns(rows[headerAt]);
  const data = rows.slice(headerAt + 1).filter((row) => row.some((value) => value.trim()));
  const dayFirst = dayComesFirst(data.map((row) => (row[map.birthday] ?? '').trim()));

  const contacts = data.map((row) => {
    // Removes the guard that export adds to stop spreadsheets running a value as a formula.
    const cell = (index) => (row[index] ?? '').trim().replace(/^'(?=[=@+-])/, '');
    // Google marks the preferred one with a star before its label.
    const tag = (labels, i, fallback = '') => {
      const raw = labels[i] ?? labels[0] ?? fallback;
      return {
        label: raw.replace(/^\*\s*/, '').toLowerCase(),
        ...(raw.startsWith('*') && (i === 0 || labels[i] !== undefined) && { preferred: true }),
      };
    };
    const labelled = (entries) => entries.flatMap(({ index, labelIndex, label }) => {
      const labels = split(cell(labelIndex));
      return split(cell(index)).map((value, i) => ({ ...tag(labels, i, label), value }));
    });
    /** The line and the named parts from columns that each hold one part. */
    const assemble = (columnsOfParts) => {
      const found = [...columnsOfParts]
        .sort((a, b) => PART_ORDER.indexOf(a.part) - PART_ORDER.indexOf(b.part))
        .map(({ index, part }) => [PART_COLUMNS[part], cell(index)])
        .filter(([, value]) => value);
      const fields = {};
      for (const [field, value] of found) fields[field] = fields[field] ? `${fields[field]}, ${value}` : value;
      return { value: found.map(([, value]) => value).join(', '), fields };
    };

    const addresses = labelled(map.addresses);
    for (const { formatted, labelIndex, parts } of Object.values(map.numbered)) {
      const labels = split(cell(labelIndex));
      const lines = split(cell(formatted));
      const { fields } = assemble(parts);
      if (!lines.length && !Object.keys(fields).length) continue;
      // Several lines in one cell cannot be told apart by their parts.
      (lines.length ? lines : ['']).forEach((value, i) => {
        addresses.push({ ...tag(labels, i), value, ...(lines.length < 2 && fields) });
      });
    }
    for (const [label, parts] of Object.entries(map.structured)) {
      const { value, fields } = assemble(parts);
      if (value) addresses.push({ label: label === 'business' ? 'work' : label, value, ...fields });
    }

    let favorite = /^(true|yes|1)$/i.test(cell(map.favorite));
    const groups = map.groups.flatMap((index) => split(cell(index)).flatMap((v) => split(v, ';')))
      .map((group) => group.replace(/^\* /, ''))
      .filter((group) => {
        if (group === 'starred') favorite = true;
        return group !== 'starred' && group !== 'myContacts';
      });

    const emails = labelled(map.emails);
    const phones = labelled(map.phones);
    const company = cell(map.company);
    const nickname = cell(map.nickname);
    const days = Number(cell(map.keepInTouchDays));
    return {
      ...nameFrom({
        name: cell(map.name),
        first: cell(map.first),
        middle: cell(map.middle),
        last: cell(map.last),
        fallback: [nickname, company, emails[0]?.value, phones[0]?.value],
      }),
      namePrefix: cell(map.namePrefix),
      nameSuffix: cell(map.nameSuffix),
      nickname,
      relationship: cell(map.relationship),
      howWeMet: cell(map.howWeMet),
      related: map.relations.flatMap(({ index, labelIndex }) => relatedPeople(cell(index), cell(labelIndex))),
      company,
      jobTitle: cell(map.jobTitle),
      birthday: parseDate(cell(map.birthday), dayFirst),
      notes: cell(map.notes),
      emails,
      phones,
      addresses,
      imAddresses: labelled(map.ims),
      links: map.links.flatMap((index) => split(cell(index))),
      groups,
      favorite,
      keepInTouchDays: Number.isInteger(days) && days > 0 && days <= 3650 ? days : null,
    };
  });
  return { contacts, columns: map.used, ignored: map.ignored };
}
