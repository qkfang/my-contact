// Works out first, middle and last names from a full name, and puts them back together.
// Used by the server and the web page, so both fill them in the same way.

export const NAME_PARTS = ['firstName', 'middleName', 'lastName'];

const CJK = /^[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af々]+$/;
const KANA = /[\u3040-\u30ff]/;
const COMPOUND_SURNAMES = new Set(('欧阳 歐陽 司马 司馬 诸葛 諸葛 上官 皇甫 夏侯 尉迟 尉遲 长孙 長孫 慕容 令狐 公孙 公孫 '
  + '东方 東方 西门 西門 独孤 獨孤 端木 轩辕 軒轅 司徒 남궁 황보 제갈 선우 서문 독고 사공').split(' '));
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'rev']);
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'phd', 'md', 'esq']);
// These start a family name, as in "Maria de la Cruz".
const PARTICLES = new Set(['van', 'von', 'de', 'del', 'della', 'der', 'den', 'di', 'da', 'dos', 'das', 'du', 'la', 'le',
  'ter', 'ten', 'bin', 'binti', 'al', 'el', 'st']);

const plain = (word) => word.toLowerCase().replace(/\./g, '');
const parts = (firstName = '', middleName = '', lastName = '') => ({ firstName, middleName, lastName });

/** A Chinese, Japanese or Korean name written without spaces, family name first. */
function splitCjk(word) {
  // Kana names cannot be divided by length, and 妈妈 or 小明 is what someone is called, not a full name.
  if (word.length < 2 || KANA.test(word) || /^[小阿老]|^(.)\1$/.test(word)) return parts(word);
  let family = 0;
  if (word.length > 2 && COMPOUND_SURNAMES.has(word.slice(0, 2))) family = 2;
  else if (word.length <= 3) family = 1;
  else if (word.length === 4) family = 2;
  return family ? parts(word.slice(family), '', word.slice(0, family)) : parts(word);
}

/**
 * The best guess at the parts of a full name. They are blank when the name is not a person's:
 * an email address, a phone number, a couple or the company.
 */
export function splitName(name, company = '') {
  // Nicknames in brackets or quotes are not part of the name.
  const text = String(name ?? '').replace(/\([^)]*\)|（[^）]*）|"[^"]*"|“[^”]*”/g, ' ').trim();
  if (!text || /[@\d&+]/.test(text) || text.toLowerCase() === company.trim().toLowerCase()) return parts();

  const [before, ...after] = text.split(/[,，]/).map((piece) => piece.split(/\s+/).filter(Boolean));
  let words = before;
  const rest = after.flat().filter((word) => !SUFFIXES.has(plain(word)));
  // "Smith, John" is family name first. Otherwise what follows a comma is a title or a job.
  const reversed = rest.length > 0 && (before.length === 1 || PARTICLES.has(plain(before[0] ?? '')));
  if (reversed) words = rest;

  while (words.length > 1 && TITLES.has(plain(words[0]))) words = words.slice(1);
  while (words.length > 1 && SUFFIXES.has(plain(words.at(-1)))) words = words.slice(0, -1);
  if (reversed) return parts(words[0], words.slice(1).join(' '), before.join(' '));
  if (!words.length) return parts();

  // In "Tom Wang 王小明" the two are the same person written twice.
  const latin = words.filter((word) => !CJK.test(word));
  if (latin.length && latin.length < words.length) words = latin;

  if (words.length === 1) return CJK.test(words[0]) ? splitCjk(words[0]) : parts(words[0]);
  if (words.every((word) => CJK.test(word))) return parts(words.slice(1).join(''), '', words[0]);
  let last = words.findIndex((word, i) => i > 0 && i < words.length - 1 && PARTICLES.has(plain(word)));
  if (last < 0) last = words.length - 1;
  return parts(words[0], words.slice(1, last).join(' '), words.slice(last).join(' '));
}

export function joinName({ firstName = '', middleName = '', lastName = '' }) {
  const given = [firstName, middleName, lastName].map((part) => part.trim()).filter(Boolean);
  if (firstName && lastName && given.every((part) => CJK.test(part.trim()))) {
    return [lastName, middleName, firstName].map((part) => part.trim()).join('');
  }
  return given.join(' ');
}

/** The record with its name parts. Records saved before there were any get them from the name. */
export const withNameParts = (record) => (NAME_PARTS.some((key) => record[key])
  ? { ...record, ...parts(record.firstName, record.middleName, record.lastName) }
  : { ...record, ...splitName(record.name, record.company) });

const DETAILS = [
  'nickname', 'relationship', 'howWeMet', 'company', 'jobTitle', 'birthday', 'notes', 'emails', 'phones', 'addresses',
  'imAddresses', 'relatedNames', 'groups', 'links', 'relations', 'keepInTouchDays', 'lastContactedAt', 'photoVersion',
  'fileCount', 'faceCount',
];

/** Nothing is recorded but the name. Folder, category, favorite and archived only file a person. */
export const nameOnly = (contact) => DETAILS.every((key) => {
  const value = contact[key];
  return Array.isArray(value) ? !value.length : !value;
});
