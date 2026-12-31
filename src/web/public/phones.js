// Phone numbers in parts: country code, area code and number, written as "+86 21 62593458".

export const PHONE_PARTS = { countryCode: 'Country code', areaCode: 'Area code', number: 'Number' };

// Where the area code is at the start of the rest of a number. Mobile numbers have none.
const AREA_CODES = {
  1: /^[2-9]\d\d(?=\d{7}$)/,
  61: /^[2378](?=\d{8}$)/,
  65: null,
  86: /^(?:10|2\d)(?=\d{8}$)|^[3-9]\d\d(?=\d{7,8}$)/,
  852: null,
  853: null,
};

export function formatPhone({ countryCode = '', areaCode = '', number = '' }) {
  const code = countryCode.replace(/\D/g, '');
  return [code && `+${code}`, areaCode.trim(), number.trim()].filter(Boolean).join(' ');
}

/** The parts of a number from a known country, or null. Anything else is left as it was written. */
export function splitPhone(value) {
  const line = value.trim().replace(/^00/, '+');
  if (!/^\+[\d\s().-]+$/.test(line)) return null;
  const digits = line.replace(/\D/g, '');
  const countryCode = Object.keys(AREA_CODES).find((code) => digits.startsWith(code));
  if (!countryCode) return null;
  // The 0 dialled inside Australia and China is not part of the number from outside.
  const national = digits.slice(countryCode.length);
  const rest = national.replace(/^0/, '');
  if (rest.length < 6) return null;
  const areaCode = AREA_CODES[countryCode]?.exec(rest)?.[0] ?? '';
  // The number keeps the grouping it was written with.
  let at = 0;
  for (let left = countryCode.length + national.length - rest.length + areaCode.length; left; at += 1) {
    if (/\d/.test(line[at])) left -= 1;
  }
  return { countryCode, ...(areaCode && { areaCode }), number: line.slice(at).replace(/^[\s().-]+/, '') };
}

/** The parts of one phone entry. Those given are kept while they still make up its number. */
export function phoneParts(item) {
  const given = Object.fromEntries(Object.keys(PHONE_PARTS)
    .map((part) => [part, String(item?.[part] ?? '').trim()])
    .map(([part, text]) => [part, part === 'countryCode' ? text.replace(/\D/g, '') : text])
    .filter(([, text]) => text));
  const value = String((typeof item === 'string' ? item : item?.value) ?? '').trim();
  const line = value || formatPhone(given);
  const agree = Boolean(given.countryCode && given.number) && formatPhone(given) === line;
  if (agree && given.areaCode) return given;
  return splitPhone(line) ?? (agree ? given : {});
}
