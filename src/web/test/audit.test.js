import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { PNG, form, start } from './helpers.js';

const setup = async (t) => {
  const app = await start();
  t.after(app.close);
  const add = async (body) => (await app.call('/api/contacts', { method: 'POST', body })).body;
  const log = async (id) => (await app.call(`/api/contacts/${id}/log`)).body;
  return { ...app, add, log };
};
const changed = (entry) => Object.fromEntries(entry.changes.map((c) => [c.field, [c.from, c.to]]));

test('each change is logged with who made it and the old and new values', async (t) => {
  const { call, add, log } = await setup(t);
  const ann = await add({ name: 'Ann Lee', company: 'Acme', phones: [{ label: 'mobile', value: '0400 000 001' }] });

  await call(`/api/contacts/${ann.id}`, { method: 'PATCH', body: { company: 'Initech', favorite: true } });
  // Saving what is already there changes nothing, and is not logged.
  await call(`/api/contacts/${ann.id}`, { method: 'PATCH', body: { company: 'Initech' } });
  await call(`/api/contacts/${ann.id}/photo`, { method: 'PUT', body: form('photo', PNG, 'a.png') });

  const [photo, edited, created, ...more] = await log(ann.id);
  assert.deepEqual(more, []);
  assert.deepEqual([edited.action, edited.by, edited.source], ['updated', 'Local user', 'web']);
  assert.ok(Date.parse(edited.at));
  assert.deepEqual(changed(edited), { Company: ['Acme', 'Initech'], Favorite: ['No', 'Yes'] });
  // An upload keeps who sent it.
  assert.deepEqual([photo.by, changed(photo)], ['Local user', { Photo: ['', 'New photo'] }]);
  assert.equal(created.action, 'created');
  assert.deepEqual(changed(created).Phones, ['', 'mobile: 0400 000 001']);
});

test('changes that reach other people are logged by name, until they are deleted for good', async (t) => {
  const { call, add, log } = await setup(t);
  const [ann, bo] = [await add({ name: 'Ann' }), await add({ name: 'Bo' })];
  const folder = (await call('/api/setup/folders', { method: 'POST', body: { name: 'Work' } })).body.folders[0];

  await call(`/api/contacts/${ann.id}/relations`, { method: 'POST', body: { to: bo.id, type: 'child' } });
  await call('/api/contacts/bulk', { method: 'POST', body: { action: 'setFolder', ids: [ann.id], value: folder.id } });
  await call(`/api/setup/folders/${folder.id}`, { method: 'DELETE' });
  await call(`/api/contacts/${bo.id}`, { method: 'DELETE' });
  await call('/api/contacts/bulk', { method: 'POST', body: { action: 'purge', ids: [bo.id] } });

  const [unlinked, unfiled, filed, linked] = await log(ann.id);
  assert.deepEqual(changed(linked), { Relationships: ['', 'Child: Bo'] });
  assert.deepEqual(changed(filed), { Folder: ['', 'Work'] });
  assert.deepEqual(changed(unfiled), { Folder: ['Work', ''] });
  assert.deepEqual(changed(unlinked), { Relationships: ['Child: Bo', ''] });
  assert.equal((await call(`/api/contacts/${bo.id}/log`)).status, 404);
});

test('changes by an agent over MCP are logged under the name of its token', async (t) => {
  const { call, base, add, log } = await setup(t);
  const ann = await add({ name: 'Ann' });
  const { token } = (await call('/api/tokens', { method: 'POST', body: { name: 'Helper', scope: 'write', days: 7 } })).body;
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  t.after(() => client.close());
  const run = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);

  await run('update_person', { id: ann.id, jobTitle: 'Chef' });
  await run('log_interaction', { id: ann.id, type: 'call', note: 'Hi', date: '2026-05-01' });

  const { entries } = await run('get_change_log', { id: ann.id });
  assert.deepEqual(entries.slice(0, 2).map((e) => [e.by, e.source, changed(e)]), [
    ['Helper', 'mcp', { Activity: ['', '2026-05-01 call: Hi'] }],
    ['Helper', 'mcp', { 'Job title': ['', 'Chef'] }],
  ]);
  assert.deepEqual(await log(ann.id), entries);
});
