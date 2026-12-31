import { nameFrom, parseDate, relatedPerson } from './csv.js';
import { formatAddress, ADDRESS_PARTS } from '../../public/addresses.js';

// Android's numbers for its relation types. 0 is a label of the user's own.
const ANDROID_RELATIONS = ['', 'assistant', 'brother', 'child', 'domestic partner', 'father', 'friend', 'manager',
  'mother', 'parent', 'partner', 'referred by', 'relative', 'sister', 'spouse'];
// Instant messaging properties from before IMPP.
const IM_PROPERTIES = /^X-(AIM|ICQ|JABBER|MSN|YAHOO|SKYPE|SKYPE-USERNAME|GOOGLE-TALK|GTALK|QQ|WECHAT)$/;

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

const isPreferred = (p) => p.types.includes('pref') || p.params.PREF === '1';
const preferred = (p) => (isPreferred(p) ? { preferred: true } : {});
const oneLine = (value) => value.replace(/\s*[\r\n]+\s*/g, ', ');
const words = (components) => components.join(' ').split(/\s+/).filter(Boolean).sort().join(' ');

/** The seven components of an ADR, by name. */
const namedParts = (components) => Object.fromEntries(Object.keys(ADDRESS_PARTS)
  .map((key, i) => [key, oneLine(components[i] ?? '')]).filter(([, value]) => value));

/**
 * Samsung repeats each address in X-SAMSUNGADR, with the district apart from the city and the
 * address as one line at the end. The two are read as one address.
 */
function addressesOf(properties, labelOf) {
  const samsung = properties.filter((p) => p.name === 'X-SAMSUNGADR').map((p) => parts(p.value, ';'));
  const addresses = properties.filter((p) => p.name === 'ADR').map((p) => {
    const components = parts(p.value, ';');
    const at = samsung.findIndex((other) => words(other.slice(0, 7)) === words(components.slice(0, 7)));
    const [better] = at < 0 ? [] : samsung.splice(at, 1);
    const own = p.group && properties.find((o) => o.name === 'X-FORMATTED-ADDRESS' && o.group === p.group);
    const fields = namedParts(better ?? components);
    const formatted = own ? unescape(own.value) : better?.[7];
    return { label: labelOf(p), value: oneLine(formatted || formatAddress(fields)), ...fields, ...preferred(p) };
  });
  // Any that only Samsung's property has.
  for (const components of samsung) {
    const fields = namedParts(components);
    addresses.push({ label: '', value: oneLine(components[7] || formatAddress(fields)), ...fields });
  }
  return addresses;
}

/** IMPP and the older properties named after a service. The label is the service. */
function imOf(p) {
  let value = unescape(p.value);
  let label = IM_PROPERTIES.exec(p.name)?.[1].toLowerCase().replace('-username', '');
  if (!label) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1];
    label = (p.params['X-SERVICE-TYPE'] ?? (scheme?.toLowerCase() === 'x-apple' ? '' : scheme) ?? '').toLowerCase();
    const slug = label.replace(/[^a-z0-9]+/g, '-');
    if (scheme && [slug, 'x-apple'].includes(scheme.toLowerCase())) value = value.slice(scheme.length + 1);
  }
  return { label, value, ...preferred(p) };
}

/** Android keeps some fields as "vnd.android.cursor.item/<kind>;value;type;label;…". */
function androidFields(properties) {
  const nicknames = [];
  const related = [];
  for (const p of properties.filter((o) => o.name === 'X-ANDROID-CUSTOM')) {
    const [mime, value = '', type, label] = parts(p.value, ';');
    if (!value) continue;
    if (mime.endsWith('/nickname')) nicknames.push(value);
    else if (mime.endsWith('/relation')) {
      related.push(relatedPerson(type === '0' ? label ?? '' : ANDROID_RELATIONS[type] ?? '', value));
    }
  }
  return { nicknames, related };
}

/** A picture inside the card. One that is only linked to is left out. */
function photoOf(p) {
  if (!p) return null;
  const data = /^data:[^,]*;base64,/i.exec(p.value)?.[0];
  if (!data && !/^(b|base64)$/i.test(p.params.ENCODING ?? '')) return null;
  const buffer = Buffer.from(p.value.slice(data?.length ?? 0), 'base64');
  return buffer.length ? buffer : null;
}

function toContact(properties) {
  const first = (name) => properties.find((p) => p.name === name);
  const all = (name) => properties.filter((p) => p.name === name);
  // Apple writes custom labels as a separate property in the same group.
  const labelOf = (p) => {
    const custom = p.group && properties.find((o) => o.name === 'X-ABLABEL' && o.group === p.group);
    if (custom) return unescape(custom.value).replace(/^_\$!<(.*)>!\$_$/, '$1').toLowerCase();
    // vCard 2.1 writes types of the user's own, such as X-OTHER.
    const types = p.types.map((t) => t.replace(/^x-/, '')).filter((t) => !IGNORED_TYPES.has(t));
    const kind = types.includes('cell') ? 'mobile' : types.find((t) => t !== 'fax');
    return types.includes('fax') ? [kind, 'fax'].filter(Boolean).join(' ') : (kind ?? '');
  };

  const [family = '', given = '', middle = '', namePrefix = '', nameSuffix = ''] = parts(first('N')?.value ?? '', ';');
  const emails = all('EMAIL').map((p) => ({ label: labelOf(p), value: unescape(p.value), ...preferred(p) }));
  const phones = all('TEL').map((p) => ({
    label: labelOf(p), value: unescape(p.value).replace(/^tel:/i, ''), ...preferred(p),
  }));
  const company = parts(first('ORG')?.value ?? '', ';').filter(Boolean).join(', ');
  const android = androidFields(properties);
  const nickname = [...new Set([...all('NICKNAME').map((p) => unescape(p.value)), ...android.nicknames])]
    .filter(Boolean).join(', ');

  const bday = first('BDAY');
  let birthday = parseDate(unescape(bday?.value ?? ''));
  // Apple stores a birthday without a year as 1604.
  if (bday?.params['X-APPLE-OMIT-YEAR']) birthday = birthday.replace(/^\d{4}/, '-');

  const fullName = unescape(first('FN')?.value ?? '');
  // Some apps put the whole name where the first name goes, so it is worked out again.
  const unsplit = !family && !middle && given === fullName;
  const days = Number(first('X-KEEP-IN-TOUCH-DAYS')?.value);
  return {
    ...nameFrom({
      name: fullName,
      first: unsplit ? '' : given,
      middle,
      last: family,
      fallback: [nickname, company, emails[0]?.value, phones[0]?.value],
    }),
    namePrefix,
    nameSuffix,
    nickname,
    relationship: unescape(first('X-RELATIONSHIP')?.value ?? ''),
    howWeMet: unescape(first('X-HOW-WE-MET')?.value ?? ''),
    related: [...[...all('RELATED'), ...all('X-ABRELATEDNAMES')]
      .map((p) => relatedPerson(labelOf(p), unescape(p.value))), ...android.related]
      // RELATED may also point at another card by ID, which means nothing here.
      .filter((r) => r.name && !/^urn:|^https?:/i.test(r.name)),
    company,
    jobTitle: unescape(first('TITLE')?.value ?? ''),
    birthday,
    notes: all('NOTE').map((p) => unescape(p.value)).join('\n\n'),
    emails,
    phones,
    addresses: addressesOf(properties, labelOf),
    imAddresses: properties.filter((p) => p.name === 'IMPP' || IM_PROPERTIES.test(p.name)).map(imOf),
    photo: photoOf(first('PHOTO')),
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
