import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../lib/app.js';
import { localStores } from '../lib/stores/local.js';

async function start(env = {}) {
  const stores = await localStores();
  const server = createApp({ ...stores, env, log: { error: () => {} } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const json = body && !(body instanceof FormData);
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'x-requested-with': 'my-contact', ...(json && { 'content-type': 'application/json' }), ...headers },
      body: json ? JSON.stringify(body) : body,
    });
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.includes('json');
    return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
  };
  return { call, stores, close: () => server.close() };
}

const form = (field, content, name, extra = {}) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(extra)) body.append(key, value);
  body.append(field, new Blob([content]), name);
  return body;
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('a person can be added, changed, logged against and deleted with their files', async (t) => {
  const { call, stores, close } = await start();
  t.after(close);

  const created = await call('/api/contacts', {
    method: 'POST',
    body: { name: ' Ann Lee ', phones: [{ label: 'mobile', value: '0412 345 678' }], keepInTouchDays: 30, ownerId: 'x' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.name, 'Ann Lee');
  const url = `/api/contacts/${created.body.id}`;

  assert.equal((await call('/api/contacts', { method: 'POST', body: { name: ' ' } })).status, 400);
  assert.equal((await call(url, { method: 'PUT', body: { name: 'Ann', birthday: '1990-02-30' } })).status, 400);

  await call(`${url}/interactions`, { method: 'POST', body: { date: '2026-05-01', type: 'call', note: 'Hi' } });
  const uploaded = await call(`${url}/files`, { method: 'POST', body: form('files', 'hello', '合同 <1>.html') });
  assert.equal(uploaded.status, 201);
  const [file] = uploaded.body.files;
  assert.equal(file.name, '合同 <1>.html');
  assert.equal(file.blob, undefined);

  const download = await call(`${url}/files/${file.id}`);
  assert.equal(download.body, 'hello');
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');

  assert.equal((await call(`${url}/photo`, { method: 'PUT', body: form('photo', '<svg/>', 'a.png') })).status, 400);
  assert.equal((await call(`${url}/photo`, { method: 'PUT', body: form('photo', PNG, 'a.png') })).status, 200);

  // Editing the details keeps the activity, files and photo.
  await call(url, { method: 'PUT', body: { name: 'Ann Lee', company: 'Acme' } });
  const [listed] = (await call('/api/contacts')).body;
  assert.equal(listed.company, 'Acme');
  assert.equal(listed.fileCount, 1);
  assert.equal(listed.lastContactedAt, '2026-05-01');
  assert.ok(listed.photoVersion);
  assert.equal(listed.ownerId, undefined);

  const [record] = await stores.contacts.list('local');
  assert.equal((await call(url, { method: 'DELETE' })).status, 204);
  assert.equal(await stores.files.open(record.files[0].blob), null);
  assert.equal(await stores.files.open(record.photo.blob), null);
  assert.equal((await call(url)).status, 404);
});

test('merging moves details and files to the person who is kept', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const add = async (body) => (await call('/api/contacts', { method: 'POST', body })).body.id;
  const keep = await add({ name: 'Bo', groups: ['Family'], emails: [{ value: 'bo@example.com' }] });
  const other = await add({ name: 'Bo Chen', groups: ['Work'], company: 'Acme' });
  await call(`/api/contacts/${other}/files`, { method: 'POST', body: form('files', 'cv', 'cv.txt') });

  const merged = (await call('/api/contacts/merge', { method: 'POST', body: { ids: [keep, other] } })).body;
  assert.equal(merged.name, 'Bo');
  assert.equal(merged.company, 'Acme');
  assert.deepEqual(merged.groups, ['Family', 'Work']);
  assert.equal((await call(`/api/contacts/${keep}/files/${merged.files[0].id}`)).body, 'cv');
  assert.equal((await call('/api/contacts')).body.length, 1);
});

test('importing skips or merges people already there', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const csv = 'Name,E-mail 1 - Value,Phone 1 - Value\nCara,cara@example.com,\nDev,,0400 111 222\n';
  const run = (content, mode) =>
    call('/api/import', { method: 'POST', body: form('file', content, 'c.csv', { mode }) });

  assert.deepEqual((await run(csv, 'skip')).body, { created: 2, updated: 0, skipped: 0, unreadable: 0 });
  const again = 'Name,E-mail,Phone,Company\nCara C,CARA@example.com,,Acme\nDev,,+61 400 111 222,\n';
  const preview = await call('/api/import/preview', { method: 'POST', body: form('file', again, 'c.csv') });
  assert.equal(preview.body.duplicates, 2);
  assert.deepEqual((await run(again, 'skip')).body, { created: 0, updated: 0, skipped: 2, unreadable: 0 });
  assert.equal((await run(again, 'merge')).body.updated, 2);

  const all = (await call('/api/contacts')).body;
  assert.equal(all.length, 2);
  assert.equal(all.find((c) => c.name === 'Cara').company, 'Acme');
  assert.equal((await run('just,some,columns\n1,2,3\n', 'skip')).status, 400);
});

test('requests from other sites and unsigned requests are refused', async (t) => {
  const local = await start();
  t.after(local.close);
  const post = { method: 'POST', body: { name: 'Eve' }, headers: { 'x-requested-with': '' } };
  assert.equal((await local.call('/api/contacts', post)).status, 403);

  const unprotected = await start({ WEBSITE_SITE_NAME: 'web' });
  t.after(unprotected.close);
  const forged = { headers: { 'x-ms-client-principal-id': 'someone' } };
  assert.equal((await unprotected.call('/api/contacts', forged)).status, 503);
  assert.equal((await unprotected.call('/healthz')).status, 503);

  const hosted = await start({ WEBSITE_SITE_NAME: 'web', WEBSITE_AUTH_ENABLED: 'True' });
  t.after(hosted.close);
  assert.equal((await hosted.call('/api/contacts')).status, 401);
  assert.equal((await hosted.call('/healthz')).status, 200);
});

test('each signed-in user sees only their own people', async (t) => {
  const { call, close } = await start({ WEBSITE_SITE_NAME: 'web', WEBSITE_AUTH_ENABLED: 'true' });
  t.after(close);
  const as = (oid) => ({
    'x-ms-client-principal': Buffer.from(JSON.stringify({ claims: [{ typ: 'oid', val: oid }] })).toString('base64'),
  });

  const { body } = await call('/api/contacts', { method: 'POST', body: { name: 'Fay' }, headers: as('one') });
  assert.equal((await call('/api/contacts', { headers: as('two') })).body.length, 0);
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await call(`/api/contacts/${body.id}`, { method, headers: as('two') })).status, 404);
  }
  assert.equal((await call(`/api/contacts/${body.id}`, { headers: as('one') })).status, 200);
});
