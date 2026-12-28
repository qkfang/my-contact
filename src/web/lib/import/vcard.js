import { displayName, parseDate } from './csv.js';
import { relationType } from '../../public/relations.js';

/** Joins folded lines, including the soft line breaks of quoted-printable in vCard 2.1. */
function unfold(content) {
  const lines = [];
  for (const line of content.split(/\r\n|\n|\r/)) {
    const previous = lines.at(-1);
    if (previous !== undefined && /^[ \t]/.test(line)) lines[lines.length - 1] += line.slice(1);
    else if (previous?.endsWith('=') && /ENCODING=QUOTED-PRINTABLE/i.test(previous)) {
      lines[lines.length - 1] = previous.slice(0, -1) + line;
    } else lines.push(line);
  }
  return lines;
}

function quotedPrintable(value, charset) {
  const bytes = [];
  for (let i = 0; i < value.length; i++) {
    const hex = value[i] === '=' && value.slice(i + 1, i + 3);
    if (hex && /^[0-9a-f]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(...Buffer.from(value[i]));
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(bytes));
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

/** Splits on a separator that is not escaped, then removes the escapes. */
function parts(value, separator) {
  const result = [''];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) {
      const next = value[++i];
      result[result.length - 1] += next === 'n' || next === 'N' ? '\n' : next;
    } else if (value[i] === separator) result.push('');
    else result[result.length - 1] += value[i];
  }
  return result.map((part) => part.trim());
}

const unescape = (value) => parts(value, undefined)[0];

function property(line) {
  const match = /^((?:[^:;"]|"[^"]*")+)((?:;(?:[^:;"]|"[^"]*")*)*):(.*)$/s.exec(line);
  if (!match) return null;
  const [, head, rawParams, rawValue] = match;
  const dot = head.lastIndexOf('.');
  const params = {};
  const types = [];
  for (const param of rawParams.split(';').filter(Boolean)) {
    const [key, value] = param.includes('=') ? param.split(/=(.*)/s) : ['TYPE', param];
    const name = key.toUpperCase();
    if (name === 'TYPE') types.push(...value.replace(/"/g, '').split(',').map((t) => t.toLowerCase()));
    else params[name] = value.replace(/"/g, '');
  }
  const value = /^quoted-printable$/i.test(params.ENCODING ?? '')
    ? quotedPrintable(rawValue, params.CHARSET)
    : rawValue;
  return { group: dot < 0 ? '' : head.slice(0, dot), name: head.slice(dot + 1).toUpperCase(), params, types, value };
}

const IGNORED_TYPES = new Set(['internet', 'pref', 'voice', 'x400']);

function toContact(properties) {
  const first = (name) => properties.find((p) => p.name === name);
  const all = (name) => properties.filter((p) => p.name === name);
  // Apple writes custom labels as a separate property in the same group.
  const labelOf = (p) => {
    const custom = p.group && properties.find((o) => o.name === 'X-ABLABEL' && o.group === p.group);
    if (custom) return unescape(custom.value).replace(/^_\$!<(.*)>!\$_$/, '$1').toLowerCase();
    const types = p.types.filter((t) => !IGNORED_TYPES.has(t));
    return types.includes('cell') ? 'mobile' : (types[0] ?? '');
  };

  const [family = '', given = '', middle = ''] = parts(first('N')?.value ?? '', ';');
  const emails = all('EMAIL').map((p) => ({ label: labelOf(p), value: unescape(p.value) }));
  const phones = all('TEL').map((p) => ({ label: labelOf(p), value: unescape(p.value).replace(/^tel:/i, '') }));
  const company = parts(first('ORG')?.value ?? '', ';').filter(Boolean).join(', ');
  const nickname = unescape(first('NICKNAME')?.value ?? '');

  const bday = first('BDAY');
  let birthday = parseDate(unescape(bday?.value ?? ''));
  // Apple stores a birthday without a year as 1604.
  if (bday?.params['X-APPLE-OMIT-YEAR']) birthday = birthday.replace(/^\d{4}/, '-');

  const days = Number(first('X-KEEP-IN-TOUCH-DAYS')?.value);
  return {
    name: displayName({
      name: unescape(first('FN')?.value ?? ''),
      first: given,
      middle,
      last: family,
      fallback: [nickname, company, emails[0]?.value, phones[0]?.value],
    }),
    nickname,
    relationship: unescape(first('X-RELATIONSHIP')?.value ?? ''),
    howWeMet: unescape(first('X-HOW-WE-MET')?.value ?? ''),
    related: [...all('RELATED'), ...all('X-ABRELATEDNAMES')]
      .map((p) => ({ type: relationType(labelOf(p)), name: unescape(p.value) }))
      // RELATED may also point at another card by ID, which means nothing here.
      .filter((r) => r.name && !/^urn:|^https?:/i.test(r.name)),
    company,
    jobTitle: unescape(first('TITLE')?.value ?? ''),
    birthday,
    notes: all('NOTE').map((p) => unescape(p.value)).join('\n\n'),
    emails,
    phones,
    addresses: all('ADR').map((p) => ({
      label: labelOf(p),
      value: parts(p.value, ';').filter(Boolean).join(', ').replace(/\n+/g, ', '),
    })),
    links: all('URL').map((p) => unescape(p.value)),
    groups: all('CATEGORIES').flatMap((p) => parts(p.value, ',')).filter((g) => g && g !== 'myContacts'),
    favorite: first('X-FAVORITE')?.value === '1',
    keepInTouchDays: Number.isInteger(days) && days > 0 && days <= 3650 ? days : null,
  };
}

export function parseVcard(content) {
  const contacts = [];
  let card = null;
  for (const line of unfold(content)) {
    if (/^BEGIN:VCARD\s*$/i.test(line)) card = [];
    else if (/^END:VCARD\s*$/i.test(line)) {
      if (card) contacts.push(toContact(card));
      card = null;
    } else if (card) {
      const parsed = property(line);
      if (parsed) card.push(parsed);
    }
  }
  if (!contacts.length) throw new Error('No vCards were found.');
  return contacts;
}
