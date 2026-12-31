import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PNG, form, start } from './helpers.js';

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
  assert.equal((await call(url)).status, 404);
  // Deleting moves to Trash. The files go when the person is deleted for good.
  assert.ok(await stores.files.open(record.files[0].blob));
  await call('/api/contacts/bulk', { method: 'POST', body: { action: 'purge', ids: [record.id] } });
  assert.equal(await stores.files.open(record.files[0].blob), null);
  assert.equal(await stores.files.open(record.photo.blob), null);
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

  assert.deepEqual((await run(csv, 'skip')).body, { created: 2, updated: 0, skipped: 0, unreadable: 0, linked: 0, unmatched: 0 });
  const again = 'Name,E-mail,Phone,Company\nCara C,CARA@example.com,,Acme\nDev,,+61 400 111 222,\n';
  const preview = await call('/api/import/preview', { method: 'POST', body: form('file', again, 'c.csv') });
  assert.equal(preview.body.duplicates, 2);
  assert.deepEqual((await run(again, 'skip')).body, { created: 0, updated: 0, skipped: 2, unreadable: 0, linked: 0, unmatched: 0 });
  assert.equal((await run(again, 'merge')).body.updated, 2);

  const all = (await call('/api/contacts')).body;
  assert.equal(all.length, 2);
  assert.equal(all.find((c) => c.name === 'Cara').company, 'Acme');
  assert.equal((await run('just,some,columns\n1,2,3\n', 'skip')).status, 400);
});

test('an imported card keeps its photo and unknown relations, and older clients do not erase new fields', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const card = [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Ann Lee', 'N:Lee;Ann;;Dr;', 'X-AIM:live:ann', 'RELATED;TYPE=spouse:Bo Lee',
    `PHOTO;ENCODING=b;TYPE=PNG:${PNG.toString('base64')}`, 'END:VCARD',
  ].join('\r\n');

  const result = (await call('/api/import', { method: 'POST', body: form('file', card, 'c.vcf') })).body;
  assert.equal(result.photos, 1);
  const [ann] = (await call('/api/contacts')).body;
  assert.ok(ann.photoVersion);
  assert.deepEqual(ann.relatedNames, [{ label: 'spouse', value: 'Bo Lee' }]);

  const url = `/api/contacts/${ann.id}`;
  const saved = (await call(url, { method: 'PUT', body: { name: 'Ann Lee' } })).body;
  assert.equal(saved.namePrefix, 'Dr');
  assert.deepEqual(saved.imAddresses, [{ label: 'aim', value: 'live:ann' }]);
  assert.equal(saved.relatedNames.length, 1);

  // Linking the person who was only a name takes the name off the list.
  const bo = (await call('/api/contacts', { method: 'POST', body: { name: 'Bo Lee' } })).body;
  const linked = (await call(`${url}/relations`, { method: 'POST', body: { to: bo.id, type: 'spouse' } })).body;
  assert.deepEqual(linked.relatedNames, []);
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
