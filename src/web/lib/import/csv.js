import { parse } from 'csv-parse/sync';
import { isValidDate } from '../contacts.js';
import { relationType } from '../../public/relations.js';

// Covers Google Contacts, Outlook, LinkedIn, this app's export and hand-made sheets.
const SINGLE = {
  name: ['name', 'full name', 'display name', 'formatted name', 'contact name', '姓名'],
  first: ['first name', 'given name', 'firstname'],
  middle: ['middle name', 'additional name'],
  last: ['last name', 'family name', 'surname', 'lastname'],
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
const ADDRESS_PARTS = ['street', 'street 2', 'street 3', 'city', 'state', 'postal code', 'country region', 'country'];

const clean = (header) => header.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const split = (value, separator = ':::') => value.split(separator).map((v) => v.trim()).filter(Boolean);
const isEmail = (h) => /^(primary |secondary |work |home |personal |other )?e ?mail( \d+)?( value| address)?$/.test(h);
const isPhone = (h) =>
  /^([a-z ]+ )?(phone|mobile|cell|telephone)( \d+)?( number| value)?$/.test(h) && !h.includes('fax');

function columns(header) {
  const names = header.map(clean);
  const find = (wanted) => names.findIndex((n) => wanted.includes(n));
  const map = { emails: [], phones: [], addresses: [], structured: {}, groups: [], links: [], relations: [] };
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
    if (isEmail(name)) map.emails.push(labelFor());
    else if (isPhone(name)) map.phones.push(labelFor());
    else if (/^address \d+ formatted$/.test(name) || ['address', 'home address', 'work address'].includes(name)) {
      map.addresses.push(labelFor());
    } else if (part && ADDRESS_PARTS.includes(part[2])) {
      (map.structured[part[1]] ??= []).push({ index, order: ADDRESS_PARTS.indexOf(part[2]) });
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

/** "spouse: Sam Lee" from this app's sheet, or a name with its type in a column of its own. */
function relatedPeople(value, label) {
  const names = split(value);
  const labels = split(label);
  return names.map((entry, i) => {
    const match = !labels.length && /^([^:]+):\s*(.+)$/.exec(entry);
    return match
      ? { type: relationType(match[1]), name: match[2].trim() }
      : { type: relationType((labels[i] ?? labels[0] ?? '').replace(/^\* /, '')), name: entry };
  });
}

export function displayName({ name, first, middle, last, fallback }) {
  if (name) return name;
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
  if (first && last && cjk.test(first) && cjk.test(last)) return `${last}${first}`;
  return [first, middle, last].filter(Boolean).join(' ') || fallback.find(Boolean) || '';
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
    const labelled = (entries) => entries.flatMap(({ index, labelIndex, label }) => {
      const labels = split(cell(labelIndex));
      return split(cell(index)).map((value, i) => ({
        label: (labels[i] ?? labels[0] ?? label).replace(/^\* /, '').toLowerCase(),
        value,
      }));
    });

    const addresses = labelled(map.addresses);
    for (const [label, parts] of Object.entries(map.structured)) {
      const value = [...parts].sort((a, b) => a.order - b.order).map((p) => cell(p.index)).filter(Boolean).join(', ');
      if (value) addresses.push({ label: label === 'business' ? 'work' : label, value });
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
      name: displayName({
        name: cell(map.name),
        first: cell(map.first),
        middle: cell(map.middle),
        last: cell(map.last),
        fallback: [nickname, company, emails[0]?.value, phones[0]?.value],
      }),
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
      links: map.links.flatMap((index) => split(cell(index))),
      groups,
      favorite,
      keepInTouchDays: Number.isInteger(days) && days > 0 && days <= 3650 ? days : null,
    };
  });
  return { contacts, columns: map.used, ignored: map.ignored };
}
