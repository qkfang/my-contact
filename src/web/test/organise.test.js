import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderNodes, sortBy } from '../public/organise.js';
import { start } from './helpers.js';

const client = (call) => ({
  post: (path, body) => call(`/api${path}`, { method: 'POST', body }),
  patch: (path, body) => call(`/api${path}`, { method: 'PATCH', body }),
  del: (path) => call(`/api${path}`, { method: 'DELETE' }),
  get: async (path) => (await call(`/api${path}`)).body,
});

test('people are filed in categories and folders that exist', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const api = client(call);
  const [work] = (await api.post('/setup/folders', { name: 'Work' })).body.folders;
  const [client1] = (await api.post('/setup/categories', { name: 'Client' })).body.categories;
  const filed = { folderId: work.id, categoryId: client1.id };

  const ann = (await api.post('/contacts', { name: 'Ann', ...filed })).body;
  assert.deepEqual([ann.folderId, ann.categoryId], [work.id, client1.id]);
  assert.equal((await api.post('/contacts', { name: 'Bo', folderId: 'gone' })).status, 400);
  assert.equal((await api.patch(`/contacts/${ann.id}`, { categoryId: 'gone' })).status, 400);
  assert.equal((await api.patch(`/contacts/${ann.id}`, { company: 'Acme' })).body.folderId, work.id);

  const bo = (await api.post('/contacts', { name: 'Bo' })).body;
  const bulk = (action, value) => api.post('/contacts/bulk', { action, ids: [bo.id], value });
  assert.equal((await bulk('setFolder', 'gone')).status, 400);
  assert.equal((await bulk('setFolder', work.id)).status, 200);
  assert.equal((await api.get(`/contacts/${bo.id}`)).folderId, work.id);
  await bulk('setFolder', '');
  assert.equal((await api.get(`/contacts/${bo.id}`)).folderId, null);

  // Merging keeps where the other record was filed, when the kept one is nowhere.
  const merged = (await api.post('/contacts/merge', { ids: [bo.id, ann.id] })).body;
  assert.deepEqual([merged.folderId, merged.categoryId], [work.id, client1.id]);
});

test('deleting a category or folder keeps its people and moves folders up', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const api = client(call);
  const add = async (body) => (await api.post('/setup/folders', body)).body.folders.at(-1);
  const top = await add({ name: 'Top' });
  const inner = await add({ name: 'Inner', parentId: top.id });
  const deeper = await add({ name: 'Deeper', parentId: inner.id });
  const [category] = (await api.post('/setup/categories', { name: 'C' })).body.categories;
  const { id } = (await api.post('/contacts', { name: 'Ann', folderId: inner.id, categoryId: category.id })).body;

  assert.equal((await api.patch(`/setup/folders/${top.id}`, { parentId: deeper.id })).status, 400);
  assert.equal((await api.post('/setup/folders', { name: 'top' })).status, 400);
  assert.equal((await api.post('/setup/tags', { name: 'x' })).status, 404);

  const setup = (await api.del(`/setup/folders/${inner.id}`)).body;
  assert.equal(setup.folders.find((f) => f.id === deeper.id).parentId, top.id);
  await api.del(`/setup/categories/${category.id}`);
  const ann = await api.get(`/contacts/${id}`);
  assert.deepEqual([ann.folderId, ann.categoryId], [top.id, null]);
});

test('each user has their own setup, and the tab addresses need a sign-in', async (t) => {
  const { call, close } = await start({ WEBSITE_SITE_NAME: 'web', WEBSITE_AUTH_ENABLED: 'true' });
  t.after(close);
  const as = (oid) => ({
    'x-ms-client-principal': Buffer.from(JSON.stringify({ claims: [{ typ: 'oid', val: oid }] })).toString('base64'),
  });
  await call('/api/setup/folders', { method: 'POST', body: { name: 'mine' }, headers: as('one') });
  assert.deepEqual((await call('/api/setup', { headers: as('two') })).body.folders, []);
  for (const page of ['/people?view=all', '/settings?tab=folders']) {
    assert.match((await call(page, { headers: as('one') })).body, /data-tab-name="people"/);
    assert.equal((await call(page)).status, 401);
  }
});

test('folders are listed under the folder that holds them, and blanks sort last', () => {
  const folders = [
    { id: 'b', name: 'Beta', parentId: 'a' },
    { id: 'z', name: 'Zed', parentId: null },
    { id: 'a', name: 'Alpha', parentId: null },
  ];
  assert.deepEqual(folderNodes(folders).map((n) => [n.folder.name, n.depth]), [['Alpha', 0], ['Beta', 1], ['Zed', 0]]);
  assert.deepEqual(sortBy(['b10', '', 'b9'], (v) => v), ['b9', 'b10', '']);
  assert.deepEqual(sortBy(['b10', '', 'b9'], (v) => v, false), ['b10', 'b9', '']);
});
