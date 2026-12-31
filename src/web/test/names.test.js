import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv, toVcard } from '../lib/export.js';
import { parseContacts } from '../lib/import/index.js';
import { joinName, nameOnly, splitName } from '../public/names.js';
import { start } from './helpers.js';

const partsOf = ({ firstName, middleName, lastName }) => [firstName, middleName, lastName];

test('a person with nothing but a name is told apart, wherever they are filed', () => {
  const bare = {
    name: 'Grace Ho', firstName: 'Grace', lastName: 'Ho', notes: '', phones: [], groups: [], fileCount: 0,
    keepInTouchDays: null, folderId: 'work', categoryId: 'friend', favorite: true, archived: true,
  };
  assert.equal(nameOnly(bare), true);
  for (const detail of [{ phones: [{ value: '1' }] }, { notes: 'x' }, { groups: ['a'] }, { fileCount: 1 }]) {
    assert.equal(nameOnly({ ...bare, ...detail }), false, JSON.stringify(detail));
  }
});

test('a full name is split into first, middle and last', () => {
  for (const [name, expected] of [
    ['Grace Ho', ['Grace', '', 'Ho']],
    ['  John  Paul   Smith ', ['John', 'Paul', 'Smith']],
    ['Cher', ['Cher', '', '']],
    ['Smith, John Paul', ['John', 'Paul', 'Smith']],
    ['van der Berg, Anna', ['Anna', '', 'van der Berg']],
    ['Dr. Maria de la Cruz PhD', ['Maria', '', 'de la Cruz']],
    ['John Smith, Jr.', ['John', '', 'Smith']],
    ['Jane Doe, Head of Sales', ['Jane', '', 'Doe']],
    ['Robert (Bob) "Bobby" Lee', ['Robert', '', 'Lee']],
    ['王小明', ['小明', '', '王']],
    ['欧阳娜娜', ['娜娜', '', '欧阳']],
    ['王 小明', ['小明', '', '王']],
    ['Tom Wang 王小明', ['Tom', '', 'Wang']],
    ['妈妈', ['妈妈', '', '']],
    ['jo@example.com', ['', '', '']],
    ['0400 000 001', ['', '', '']],
    ['John & Jane Smith', ['', '', '']],
  ]) assert.deepEqual(partsOf(splitName(name)), expected, name);
  assert.deepEqual(partsOf(splitName('Acme Plumbing', 'acme plumbing')), ['', '', '']);
  assert.equal(joinName({ firstName: 'John', middleName: 'Paul', lastName: 'Smith' }), 'John Paul Smith');
  assert.equal(joinName({ firstName: '小明', lastName: '王' }), '王小明');
});

test('the full name and its parts stay in step', async (t) => {
  const app = await start();
  t.after(app.close);
  const save = async (path, method, body) => {
    const response = await app.call(path, { method, body });
    assert.ok(response.status < 300, JSON.stringify(response.body));
    return response.body;
  };
  const shown = (person) => [person.name, ...partsOf(person)];

  const made = await save('/api/contacts', 'POST', { name: 'Mary Ann Smith' });
  assert.deepEqual(shown(made), ['Mary Ann Smith', 'Mary', 'Ann', 'Smith']);
  const path = `/api/contacts/${made.id}`;

  // A correction by hand is kept when something else is saved.
  assert.deepEqual(shown(await save(path, 'PATCH', { firstName: 'Mary Ann', middleName: '' })),
    ['Mary Ann Smith', 'Mary Ann', '', 'Smith']);
  assert.deepEqual(shown(await save(path, 'PATCH', { nickname: 'Maz' })), ['Mary Ann Smith', 'Mary Ann', '', 'Smith']);
  assert.deepEqual(shown(await save(path, 'PUT', { name: 'Mary Ann Smith' })), ['Mary Ann Smith', 'Mary Ann', '', 'Smith']);
  assert.deepEqual(shown(await save(path, 'PATCH', { lastName: 'Jones' })), ['Mary Ann Jones', 'Mary Ann', '', 'Jones']);
  assert.deepEqual(shown(await save(path, 'PATCH', { name: 'Kate Brown' })), ['Kate Brown', 'Kate', '', 'Brown']);
  assert.deepEqual(shown(await save(path, 'PUT', { name: 'Li Wang' })), ['Li Wang', 'Li', '', 'Wang']);
  assert.equal((await app.call(path, { method: 'PUT', body: { nickname: 'Maz' } })).status, 400);

  const fromParts = await save('/api/contacts', 'POST', { firstName: 'Sam', lastName: 'Lee' });
  assert.deepEqual(shown(fromParts), ['Sam Lee', 'Sam', '', 'Lee']);

  // Saved before there were parts: they are worked out when read, and a title is not lost by saving.
  await app.stores.contacts.update('local', made.id, ({ firstName, middleName, lastName, ...record }) =>
    ({ ...record, name: 'Dr. Ada King' }));
  assert.deepEqual(shown((await app.call(path)).body), ['Dr. Ada King', 'Ada', '', 'King']);
  assert.deepEqual(shown(await save(path, 'PUT', { name: 'Dr. Ada King', firstName: 'Ada', middleName: '', lastName: 'King' })),
    ['Dr. Ada King', 'Ada', '', 'King']);
});

test('name parts survive import and export', async () => {
  const read = async (content) => (await parseContacts(Buffer.from(content))).contacts.map((c) => [c.name, ...partsOf(c)]);
  assert.deepEqual(await read('First Name,Middle Name,Last Name\nMary Ann,,Smith\n'), [['Mary Ann Smith', 'Mary Ann', '', 'Smith']]);
  assert.deepEqual(await read('BEGIN:VCARD\nFN:Ada King\nN:;Ada King;;;\nEND:VCARD\n'), [['Ada King', 'Ada', '', 'King']]);

  const person = { name: 'Mary Ann Smith', firstName: 'Mary Ann', middleName: '', lastName: 'Smith' };
  const expected = [['Mary Ann Smith', 'Mary Ann', '', 'Smith']];
  assert.match(toVcard([person]), /N:Smith;Mary Ann;;;/);
  assert.deepEqual(await read(toVcard([person])), expected);
  assert.deepEqual(await read(toCsv([person])), expected);
});
