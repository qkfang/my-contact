import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { connections, describePath, graphOf, suggestions } from '../public/relations.js';
import { PNG, form, start } from './helpers.js';

/** A "picture" here is a PNG header followed by the letters of the people in it. */
const picture = (people) => Buffer.concat([PNG, Buffer.from(people)]);
const fakeFaces = {
  available: async () => true,
  detect: async (buffer) => [...buffer.subarray(PNG.length).toString()].map((letter, i) => {
    const descriptor = Array(26).fill(0);
    descriptor[letter.charCodeAt(0) - 97] = 1;
    return { box: { x: i / 10, y: 0, width: 0.1, height: 0.1 }, score: 1, size: 100, descriptor };
  }),
};

const addPeople = async (call, ...names) => {
  const ids = [];
  for (const name of names) ids.push((await call('/api/contacts', { method: 'POST', body: { name } })).body.id);
  return ids;
};

test('relationships work from both sides and follow merges and deletions', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const [ann, bea, cy, dup] = await addPeople(call, 'Ann', 'Bea', 'Cy', 'Cyrus');
  const relate = (id, to, type) => call(`/api/contacts/${id}/relations`, { method: 'POST', body: { to, type } });
  await relate(ann, bea, 'spouse');
  await relate(bea, dup, 'sibling');
  assert.equal((await relate(ann, ann, 'friend')).status, 400);
  // Setting it from the other side replaces the link rather than adding a second.
  await relate(bea, ann, 'partner');

  const graphNow = async () => graphOf((await call('/api/contacts')).body);
  let graph = await graphNow();
  assert.deepEqual(graph.get(ann), [{ id: bea, type: 'partner' }]);
  assert.equal(describePath(connections(graph, ann).find((c) => c.id === dup).path), 'partner → sibling');

  await call('/api/contacts/merge', { method: 'POST', body: { ids: [cy, dup] } });
  graph = await graphNow();
  assert.deepEqual(graph.get(cy), [{ id: bea, type: 'sibling' }]);

  await call(`/api/contacts/${bea}`, { method: 'DELETE' });
  const left = (await call('/api/contacts')).body;
  assert.ok(left.every((p) => p.relations.length === 0));
});

test('people in the same home or family are suggested until linked', () => {
  const people = [
    { id: '1', name: 'Ann Lee', addresses: [{ value: '1 High Street, Sydney' }] },
    { id: '2', name: 'Jo Park', addresses: [{ value: '1 high street Sydney' }] },
    { id: '3', name: 'Max Lee' },
    { id: '4', name: 'Sam Lee', relations: [{ id: '1', type: 'sibling' }] },
  ];
  assert.deepEqual(suggestions(people, '1').map((s) => [s.id, s.reason]),
    [['2', 'Same address'], ['3', 'Same family name']]);
});

test('an import links the people it mentions', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const csv = 'Name,Relationships\nAnn,spouse: Bea ::: child: Nobody\nBea,spouse: Ann\nCy,parent: ann\n';
  const { body } = await call('/api/import', { method: 'POST', body: form('file', csv, 'c.csv') });
  assert.equal(body.created, 3);
  assert.equal(body.linked, 2);
  assert.equal(body.unmatched, 1);
  const people = (await call('/api/contacts')).body;
  const ann = people.find((p) => p.name === 'Ann');
  assert.deepEqual(graphOf(people).get(ann.id).map((e) => e.type).sort(), ['child', 'spouse']);
});

test('photos teach faces, which then name people in other photos', async (t) => {
  const { call, stores, close } = await start({}, fakeFaces);
  t.after(close);
  const [ann, bea] = await addPeople(call, 'Ann', 'Bea');
  const put = (id, people) => call(`/api/contacts/${id}/photo`, { method: 'PUT', body: form('photo', picture(people), 'p.png') });

  assert.equal((await put(ann, 'a')).body.face, 'learned');
  assert.equal((await put(bea, 'bz')).body.face, 'several');

  const identify = async () => (await call('/api/faces/identify', {
    method: 'POST', body: form('photo', picture('zab'), 'g.png'),
  })).body.faces.map((f) => f.match?.name ?? null);
  assert.deepEqual(await identify(), [null, 'Ann', null]);

  const taught = await call(`/api/contacts/${bea}/faces`, {
    method: 'POST', body: form('photo', picture('zab'), 'g.png', { index: '2' }),
  });
  assert.equal(taught.body.faceCount, 1);
  assert.equal(taught.body.faces, undefined);
  assert.deepEqual(await identify(), [null, 'Ann', 'Bea']);

  const moment = await call('/api/moments', {
    method: 'POST', body: form('photo', picture('ab'), 'bbq.png', { ids: `${ann},${bea}`, date: '2026-01-26', note: 'BBQ' }),
  });
  assert.equal(moment.body.saved, 2);
  const saved = (await call(`/api/contacts/${bea}`)).body;
  assert.equal(saved.files[0].name, 'bbq.png');
  assert.equal(saved.lastContactedAt, '2026-01-26');

  await call(`/api/contacts/${ann}/faces`, { method: 'DELETE' });
  await call(`/api/contacts/${bea}/photo`, { method: 'DELETE' });
  assert.deepEqual(await identify(), [null, null, 'Bea']);
  const records = await stores.contacts.list('local');
  assert.equal(records.find((r) => r.id === ann).faces.length, 0);

  // A photo taken over in a merge still takes its face with it when removed.
  const [kept, other] = await addPeople(call, 'Cy', 'Cyrus');
  await put(other, 'c');
  await call('/api/contacts/merge', { method: 'POST', body: { ids: [kept, other] } });
  assert.equal((await call(`/api/contacts/${kept}/photo`, { method: 'DELETE' })).body.faceCount, 0);
});

test('a token from the environment opens MCP on this computer, never in Azure', async (t) => {
  const token = 'a'.repeat(64);
  const status = async (env, sent = token) => {
    const { base, close } = await start({ MYCT_LOCAL_MCP_TOKEN: token, ...env });
    t.after(close);
    const headers = { authorization: `Bearer ${sent}` };
    return (await fetch(`${base}/mcp`, { method: 'POST', headers })).status;
  };
  assert.notEqual(await status({}), 401);
  assert.equal(await status({}, 'wrong'), 401);
  assert.equal(await status({ WEBSITE_SITE_NAME: 'web-mct' }), 401);
});

test('agents reach the app over MCP with a token that limits what they can do', async (t) => {
  const { call, base, close } = await start({}, fakeFaces);
  t.after(close);
  const [ann] = await addPeople(call, 'Ann');
  const makeToken = async (scope) =>
    (await call('/api/tokens', { method: 'POST', body: { name: scope, scope, days: 30 } })).body;
  const connect = async (token) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }));
    t.after(() => client.close());
    return client;
  };
  const run = async (client, name, args) => {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };

  const read = await makeToken('read');
  const reader = await connect(read.token);
  const readTools = (await reader.listTools()).tools.map((tool) => tool.name);
  assert.ok(readTools.includes('search_people') && !readTools.includes('add_person'));

  const writer = await connect((await makeToken('write')).token);
  const added = await run(writer, 'add_person', { name: 'Bo', groups: ['Family'] });
  await run(writer, 'set_relationship', { id: ann, relatedId: added.id, type: 'child' });
  await run(writer, 'log_interaction', { id: added.id, type: 'call', note: 'Hi' });
  assert.deepEqual((await run(reader, 'search_people', { query: 'bo' })).people.map((p) => p.name), ['Bo']);
  assert.deepEqual((await run(reader, 'get_person', { id: added.id })).related, [{ id: ann, name: 'Ann', relation: 'Parent' }]);
  assert.match((await run(reader, 'get_person', { id: 'nobody' })).error, /Not found/);
  assert.ok(readTools.includes('list_folders') && !readTools.includes('move_to_folder'));
  const folder = await run(writer, 'add_folder', { name: 'Batch' });
  assert.deepEqual((await run(reader, 'list_folders', {})).folders, [folder]);
  const move = (folderId) => run(writer, 'move_to_folder', { ids: [added.id], folderId });
  assert.deepEqual(await move(folder.id), { changed: 1, unchanged: 0 });
  assert.equal((await run(reader, 'get_person', { id: added.id })).folderId, folder.id);
  assert.match((await move('gone')).error, /no longer exists/);
  await move('');
  assert.equal((await run(reader, 'get_person', { id: added.id })).folderId, null);

  const identified = await run(reader, 'identify_people_in_photo', { imageBase64: picture('a').toString('base64') });
  assert.equal(identified.faces[0].match, null);

  const [listed] = (await call('/api/tokens')).body.filter((token) => token.name === 'read');
  assert.ok(listed.lastUsedAt);
  assert.equal(listed.token, undefined);
  assert.equal((await call(`/api/tokens/${listed.id}`, { method: 'DELETE' })).status, 204);
  const post = (authorization) => fetch(`${base}/mcp`, { method: 'POST', headers: { authorization } });
  assert.equal((await post(`Bearer ${read.token}`)).status, 401);
  assert.equal((await post('')).status, 401);
});
