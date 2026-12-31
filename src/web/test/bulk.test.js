import assert from 'node:assert/strict';
import { test } from 'node:test';
import { graphOf } from '../public/relations.js';
import { form, start } from './helpers.js';

async function setup(t) {
  const app = await start();
  t.after(app.close);
  const { call } = app;
  const post = (path, body) => call(`/api${path}`, { method: 'POST', body });
  return {
    ...app,
    add: async (body) => (await post('/contacts', body)).body,
    bulk: async (action, ids, value) => (await post('/contacts/bulk', { action, ids, value })).body,
    people: async () => (await call('/api/contacts')).body,
    post,
  };
}

test('a save from an old version is refused, and one without a version still works', async (t) => {
  const { call, add } = await setup(t);
  const ann = await add({ name: 'Ann' });
  const save = (method, body) => call(`/api/contacts/${ann.id}`, { method, body });

  const first = await save('PATCH', { company: 'Acme', version: ann.updatedAt });
  assert.equal(first.status, 200);
  const stale = await save('PATCH', { company: 'Other', version: ann.updatedAt });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /changed somewhere else/);
  assert.equal((await save('PUT', { name: 'Ann', version: ann.updatedAt })).status, 409);
  assert.equal((await save('PATCH', { nickname: 'A', version: first.body.updatedAt })).status, 200);
  assert.equal((await save('PATCH', { jobTitle: 'Boss' })).body.company, 'Acme');
});

test('deleted people are in Trash, left out everywhere else, until restored or removed', async (t) => {
  const { call, stores, add, bulk, people, post } = await setup(t);
  const ann = await add({ name: 'Ann', emails: [{ value: 'ann@example.com' }] });
  const bo = await add({ name: 'Bo' });
  await post(`/contacts/${bo.id}/relations`, { to: ann.id, type: 'friend' });

  assert.deepEqual(await bulk('delete', [ann.id, 'gone']), { changed: 1, unchanged: 1 });
  assert.deepEqual((await people()).map((p) => [p.name, p.relations]), [['Bo', []]]);
  assert.deepEqual((await call('/api/trash')).body.map((p) => p.name), ['Ann']);
  assert.ok(!(await call('/api/export.csv')).body.includes('Ann'));
  assert.equal((await call(`/api/contacts/${ann.id}`, { method: 'PATCH', body: { company: 'x' } })).status, 404);
  assert.deepEqual(await bulk('favorite', [ann.id]), { changed: 0, unchanged: 1 });
  const csv = 'Name,E-mail\nAnn,ann@example.com\n';
  const preview = await call('/api/import/preview', { method: 'POST', body: form('file', csv, 'c.csv') });
  assert.equal(preview.body.duplicates, 0);

  assert.deepEqual(await bulk('restore', [ann.id, bo.id]), { changed: 1, unchanged: 1 });
  assert.equal(graphOf(await people()).get(ann.id).length, 1);

  // Only what is in Trash can be removed for good.
  assert.deepEqual(await bulk('purge', [ann.id]), { changed: 0, unchanged: 1 });
  await bulk('delete', [ann.id]);
  assert.deepEqual(await bulk('purge', [ann.id]), { changed: 1, unchanged: 0 });
  assert.deepEqual((await stores.contacts.list('local')).map((r) => [r.name, r.relations]), [['Bo', []]]);
});

test('groups are added and removed by comma, and folder and category are applied together', async (t) => {
  const { add, bulk, people, post } = await setup(t);
  const ann = await add({ name: 'Ann', groups: ['Family'] });
  const [folder] = (await post('/setup/folders', { name: 'F' })).body.folders;
  const [category] = (await post('/setup/categories', { name: 'C' })).body.categories;

  assert.deepEqual(await bulk('addGroup', [ann.id], 'family, Work, work'), { changed: 1, unchanged: 0 });
  assert.deepEqual((await people())[0].groups, ['Family', 'Work']);
  assert.deepEqual(await bulk('addGroup', [ann.id], 'WORK'), { changed: 0, unchanged: 1 });
  await bulk('removeGroup', [ann.id], 'FAMILY,work');
  assert.deepEqual((await people())[0].groups, []);

  await bulk('file', [ann.id], { folderId: folder.id, categoryId: category.id });
  await bulk('file', [ann.id], { folderId: null });
  const [filed] = await people();
  assert.deepEqual([filed.folderId, filed.categoryId], [null, category.id]);
});

test('review is marked and cleared in bulk, and a save that does not mention it keeps it', async (t) => {
  const { call, add, bulk, people } = await setup(t);
  const ann = await add({ name: 'Ann' });
  const reviews = async () => (await people()).map((p) => p.review);

  assert.deepEqual(await bulk('review', [ann.id]), { changed: 1, unchanged: 0 });
  await call(`/api/contacts/${ann.id}`, { method: 'PUT', body: { name: 'Ann' } });
  await call(`/api/contacts/${ann.id}`, { method: 'PATCH', body: { company: 'Acme' } });
  assert.deepEqual(await reviews(), [true]);
  await bulk('unreview', [ann.id]);
  assert.deepEqual(await reviews(), [false]);
});

test('duplicates and merges have their own files, so either side can be removed for good', async (t) => {
  const { call, add, bulk, people, post } = await setup(t);
  const read = async (person) => (await call(`/api/contacts/${person.id}/files/${person.files[0].id}`)).body;
  const get = async (id) => (await call(`/api/contacts/${id}`)).body;
  const keep = await add({ name: 'Bo', archived: true });
  const other = await add({ name: 'Cy', company: 'Acme' });
  await call(`/api/contacts/${other.id}/files`, { method: 'POST', body: form('files', 'cv', 'cv.txt') });

  assert.deepEqual(await bulk('duplicate', [other.id]), { changed: 1, unchanged: 0 });
  const copy = (await people()).find((p) => p.name === 'Cy (copy)');
  assert.equal(copy.company, 'Acme');

  const merged = (await post('/contacts/merge', { ids: [keep.id, other.id] })).body;
  assert.equal(merged.company, 'Acme');
  assert.equal(merged.archived, true);
  assert.deepEqual((await call('/api/trash')).body.map((p) => p.id), [other.id]);
  await bulk('purge', [other.id]);
  assert.equal(await read(await get(keep.id)), 'cv');
  assert.equal(await read(await get(copy.id)), 'cv');
});
