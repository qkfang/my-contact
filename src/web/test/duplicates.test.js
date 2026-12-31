import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDuplicates } from '../public/matching.js';
import { start } from './helpers.js';

const person = (id, name, more = {}) => ({ id, name, ...more });
const groupsOf = (people) => findDuplicates(people).map((g) => [g.contacts.map((c) => c.id), g.reasons]);

test('people are grouped by name, email or phone, with the fullest record first', () => {
  assert.deepEqual(groupsOf([
    person('a', 'Ann Lee', { phones: [{ value: '0412 345 678' }] }),
    person('b', 'Annie', { phones: [{ value: '+61 412 345 678' }], emails: [{ value: 'Ann@Example.com' }], company: 'Acme' }),
    person('c', 'A. Lee', { emails: [{ value: 'ann@example.com' }] }),
    person('d', 'Bo Chan', { firstName: 'Bo', lastName: 'Chan' }),
    person('e', 'Bo Kim Chan', { firstName: 'Bo', middleName: 'Kim', lastName: 'Chan' }),
    person('f', 'Cy'),
  ]), [[['b', 'a', 'c'], ['email', 'phone']], [['e', 'd'], ['name']]]);
});

test('a number under many names is shared, and does not group them', () => {
  const office = ['Ann', 'Bo', 'Cy', 'Di'].map((name) => person(name, name, { phones: [{ value: '02 9999 0000' }] }));
  assert.deepEqual(groupsOf(office), []);
  assert.equal(groupsOf(office.slice(0, 3)).length, 1);
});

test('a suggested merge can be edited, and is refused when a record has changed', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const post = (path, body) => call(`/api${path}`, { method: 'POST', body });
  const add = async (body) => (await post('/contacts', body)).body;
  const keep = await add({ name: 'Sam', company: 'Acme', phones: [{ value: '0412 345 678' }] });
  const other = await add({ name: 'Sam Lee', jobTitle: 'Cook', emails: [{ value: 'sam@example.com' }] });
  const ids = [keep.id, other.id];

  const { body: suggestion } = await post('/contacts/merge/preview', { ids });
  assert.deepEqual(
    [suggestion.name, suggestion.lastName, suggestion.company, suggestion.jobTitle, suggestion.phones.length, suggestion.emails.length],
    ['Sam Lee', 'Lee', 'Acme', 'Cook', 1, 1],
  );
  assert.equal((await call('/api/contacts')).body.length, 2);

  const versions = { [keep.id]: keep.updatedAt, [other.id]: other.updatedAt };
  const fields = { ...suggestion, jobTitle: 'Chef', phones: [] };
  await call(`/api/contacts/${other.id}`, { method: 'PATCH', body: { nickname: 'S' } });
  assert.equal((await post('/contacts/merge', { ids, fields, versions })).status, 409);
  assert.equal((await post('/contacts/merge', { ids, fields: { ...fields, birthday: 'soon' } })).status, 400);
  assert.equal((await call('/api/contacts')).body.length, 2);

  const { body: merged } = await post('/contacts/merge', { ids, fields });
  assert.deepEqual([merged.name, merged.jobTitle, merged.phones, merged.emails[0].value], ['Sam Lee', 'Chef', [], 'sam@example.com']);
  assert.deepEqual((await call('/api/trash')).body.map((p) => p.id), [other.id]);
});
