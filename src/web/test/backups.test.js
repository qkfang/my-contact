import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, inflateRawSync } from 'node:zlib';
import { MAX_BACKUPS } from '../lib/backups.js';
import { PNG, form, start } from './helpers.js';

/** The entries of a ZIP file by name, checked against their CRCs and the directory at the end. */
function unzip(zip) {
  const entries = {};
  let at = 0;
  while (zip.readUInt32LE(at) === 0x04034b50) {
    const packed = zip.readUInt32LE(at + 18);
    const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
    const stored = zip.subarray(start, start + packed);
    const data = zip.readUInt16LE(at + 8) === 8 ? inflateRawSync(stored) : stored;
    assert.equal(crc32(data), zip.readUInt32LE(at + 14));
    entries[zip.toString('utf8', at + 30, at + 30 + zip.readUInt16LE(at + 26))] = data;
    at = start + packed;
  }
  assert.equal(zip.readUInt16LE(zip.length - 12), Object.keys(entries).length);
  return entries;
}

const as = (oid) => ({
  'x-ms-client-principal': Buffer.from(JSON.stringify({ claims: [{ typ: 'oid', val: oid }] })).toString('base64'),
});

test('a backup keeps people with their photos and files, setup and conversations, but not faces', async (t) => {
  const { call, base, stores, close } = await start();
  t.after(close);
  const ann = (await call('/api/contacts', { method: 'POST', body: { name: 'Ann Lee', phones: [{ value: '0400 000 001' }] } })).body;
  await call(`/api/contacts/${ann.id}/photo`, { method: 'PUT', body: form('photo', PNG, 'a.png') });
  await call(`/api/contacts/${ann.id}/files`, { method: 'POST', body: form('files', 'hello', 'note.txt') });
  await call('/api/setup/categories', { method: 'POST', body: { name: 'Friends' } });
  const text = { channel: 'sms', direction: 'in', at: '2026-05-01T10:00:00Z', parties: [{ address: '0400 000 001' }], body: 'Hi' };
  await call('/api/conversations/import', { method: 'POST', body: { messages: [text] } });
  await stores.contacts.update('local', ann.id, (r) => ({ ...r, faces: [{ id: 'f', descriptor: [0.1], source: 'photo' }] }));

  const made = await call('/api/backups', { method: 'POST' });
  assert.equal(made.status, 201);
  assert.deepEqual([made.body.people, made.body.files], [1, 2]);
  const [listed] = (await call('/api/backups')).body;
  assert.equal(listed.id, made.body.id);

  const download = await fetch(`${base}/api/backups/${listed.id}`);
  assert.match(download.headers.get('content-disposition'), /^attachment; filename=my-contact-backup-\d{8}T\d{6}Z\.zip$/);
  const zip = Buffer.from(await download.arrayBuffer());
  assert.equal(zip.length, listed.size);
  const entries = unzip(zip);
  const backup = JSON.parse(entries['backup.json']);
  const [person] = backup.people;
  assert.equal(person.name, 'Ann Lee');
  assert.equal(person.ownerId, undefined);
  assert.equal(person.faces, undefined);
  assert.equal(entries[person.files[0].blob].toString(), 'hello');
  assert.deepEqual(entries[person.photo.blob], PNG);
  assert.deepEqual(backup.setup.categories.map((c) => c.name), ['Friends']);
  assert.deepEqual(backup.messages.map((m) => m.kind).sort(), ['conversation', 'message']);
  assert.ok(backup.log.some((e) => e.contactId === ann.id && e.action === 'created' && !e.ownerId));

  assert.equal((await call(`/api/backups/${listed.id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual((await call('/api/backups')).body, []);
  assert.equal((await call(`/api/backups/${listed.id}`)).status, 404);
});

test('each user has their own backups, and only so many are kept', async (t) => {
  const { call, close } = await start({ WEBSITE_SITE_NAME: 'web', WEBSITE_AUTH_ENABLED: 'true' });
  t.after(close);
  const { id } = (await call('/api/backups', { method: 'POST', headers: as('one') })).body;
  assert.deepEqual((await call('/api/backups', { headers: as('two') })).body, []);
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await call(`/api/backups/${id}`, { method, headers: as('two') })).status, 404);
  }

  for (let i = 1; i < MAX_BACKUPS; i++) await call('/api/backups', { method: 'POST', headers: as('one') });
  assert.equal((await call('/api/backups', { method: 'POST', headers: as('one') })).status, 400);
  assert.equal((await call('/api/backups', { headers: as('one') })).body.length, MAX_BACKUPS);

  assert.match((await call('/admin', { headers: as('one') })).body, /data-tab-name="admin"/);
  assert.equal((await call('/admin')).status, 401);
});
