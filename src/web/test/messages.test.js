import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { latestThreads, takeMessages } from '../public/backup.js';
import { lastTouch, latestMessages } from '../public/recency.js';
import { start } from './helpers.js';

const BACKUP = `<?xml version='1.0' ?><smses count="4">
  <sms address="0400 000 001" date="1000" type="1" body="Hi &amp; bye &#55357;&#56834; a > b" contact_name="Bo" />
  <sms address="+61400000001" date="2000" type="2" body='He said "yes"' contact_name="(Unknown)" />
  <sms address="+61400000002" date="3000" type="1" body="+61400000002 called. No Voicemail message was left. More." />
  <sms address="+61400000002" date="3500" type="3" body="draft" />
  <mms address="+61400000001~+61400000003" date="4000" msg_box="1" contact_name="Bo, Cy">
    <parts><part ct="application/smil" text="null" /><part ct="image/png" data="aGk=" /></parts>
    <addrs><addr address="+61400000003" type="137" /></addrs>
  </mms>
  <call number="+61400000001" duration="65" date="5000" type="2" contact_name="Bo" />
</smses>`;

test('a backup is read piece by piece, whatever the size of the pieces', () => {
  const read = (size) => {
    const found = [];
    let buffer = '';
    for (let at = 0; at < BACKUP.length; at += size) {
      const { messages, rest } = takeMessages(buffer + BACKUP.slice(at, at + size));
      found.push(...messages);
      buffer = rest;
    }
    return found;
  };
  const messages = read(BACKUP.length);
  assert.deepEqual(read(7), messages);
  assert.deepEqual(messages.map((m) => [m.channel, m.direction, m.status ?? m.body]), [
    ['sms', 'in', 'Hi & bye 😂 a > b'], ['sms', 'out', 'He said "yes"'], ['call', 'in', 'missed'],
    ['sms', 'in', '[Attachment]'], ['call', 'out', 'answered'],
  ]);
  assert.equal(messages[3].from, '+61400000003');
  assert.deepEqual(messages[3].parties.map((p) => p.name), ['Bo', 'Cy']);
  // Only conversations the user took part in.
  assert.deepEqual(latestThreads(messages, 5).map((m) => m.at), [1000, 2000, 5000]);
});

test('messages are grouped by who took part, linked to contacts, and saved once', async (t) => {
  const { call, close } = await start();
  t.after(close);
  const add = async (body) => (await call('/api/contacts', { method: 'POST', body })).body.id;
  const me = await add({ name: 'Ann', phones: [{ value: '+61 400 000 009' }] });
  const bo = await add({ name: 'Bo', phones: [{ value: '+61 400 000 001' }] });
  // Shares the user's number.
  const dee = await add({ name: 'Dee', phones: [{ value: '+61 400 000 009' }] });
  assert.equal((await call('/api/profile', { method: 'PUT', body: { contactId: me } })).body.name, 'Ann');
  assert.equal((await call('/api/setup')).body.me, me);

  const messages = [
    ...takeMessages(BACKUP).messages,
    // The user's own number is no party of a group, but is of a conversation with just that number.
    { channel: 'sms', at: 6000, direction: 'in', body: 'Group', parties: [{ address: '0400000009' }, { address: '+61400000001' }] },
    { channel: 'sms', at: 7000, direction: 'in', body: 'Mine', parties: [{ address: '+61400000009' }] },
  ];
  const send = (list) => call('/api/conversations/import', { method: 'POST', body: { messages: list } });
  assert.deepEqual((await send(messages)).body, { added: 7, skipped: 0, conversations: 4 });
  assert.deepEqual((await send(messages)).body, { added: 0, skipped: 7, conversations: 4 });

  const list = (await call('/api/conversations')).body;
  assert.deepEqual(list.map((c) => c.parties.map((p) => p.contactId)), [[dee], [bo], [bo, null], [null]]);
  const withBo = list[1];
  assert.deepEqual([withBo.channels.sms.count, withBo.channels.call.count], [3, 1]);

  const timeline = async (who, query = '') => (await call(`/api/timeline?who=${who}${query}`)).body;
  // Bo's own conversation, and the group Bo is in.
  const first = await timeline(bo, '&channel=sms');
  assert.deepEqual(first.messages.map((m) => m.body), ['Hi & bye 😂 a > b', 'He said "yes"', '[Attachment]', 'Group']);
  assert.equal(first.conversations.length, 2);

  const unknown = list[3];
  const link = (contactId) => call(`/api/conversations/${unknown.id}/link`, {
    method: 'PUT', body: { key: unknown.parties[0].key, contactId },
  });
  assert.equal((await link('gone')).status, 404);
  assert.equal((await link(bo)).body.parties[0].name, 'Bo');
  await send(messages);
  assert.equal((await timeline(bo)).conversations.length, 3);

  assert.equal((await call(`/api/conversations/${unknown.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await timeline(bo)).conversations.length, 2);
  assert.equal((await send([{ channel: 'post', at: 1, direction: 'in', parties: [{ address: '1' }] }])).status, 400);
});

test('a person was last in touch by their latest message, or by what was logged on them', () => {
  const day = (month, date) => Date.UTC(2026, month - 1, date) / 86400000;
  const at = (month, date) => new Date(2026, month - 1, date, 23, 30).toISOString();
  const latest = latestMessages([
    { parties: [{ contactId: 'bo' }, { contactId: null }], channels: { sms: { at: at(6, 1) }, call: { at: at(5, 1) } } },
    // A group counts for everyone in it.
    { parties: [{ contactId: 'bo' }, { contactId: 'cy' }], channels: { chat: { at: at(3, 1) } } },
  ]);
  assert.deepEqual([...latest].map(([id, m]) => [id, m.channel]), [['bo', 'sms'], ['cy', 'chat']]);

  const touch = (logged, message, today = day(6, 15)) => {
    const found = lastTouch({ lastContactedAt: logged }, message, today);
    return found && [found.day, found.channel, found.period?.short ?? null];
  };
  assert.deepEqual(touch('', latest.get('bo')), [day(6, 1), 'sms', '2w']);
  assert.deepEqual(touch('2026-06-10', latest.get('bo')), [day(6, 10), '', '2w']);
  assert.deepEqual(touch('2026-01-01', latest.get('bo')), [day(6, 1), 'sms', '2w']);
  assert.deepEqual(touch('', latest.get('bo'), day(6, 16)), [day(6, 1), 'sms', '1m']);
  assert.deepEqual(touch('', latest.get('cy')), [day(3, 1), 'chat', '6m']);
  assert.deepEqual(touch('2025-07-01'), [Date.UTC(2025, 6, 1) / 86400000, '', '1y']);
  assert.deepEqual(touch('2025-01-01'), [Date.UTC(2025, 0, 1) / 86400000, '', null]);
  assert.equal(touch(''), null);
});

test('agents save and read conversations over MCP', async (t) => {
  const token = 'a'.repeat(64);
  const { base, close } = await start({ MYCT_LOCAL_MCP_TOKEN: token });
  t.after(close);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  }));
  t.after(() => client.close());
  const run = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);

  const messages = [1, 2, 3].map((n) => ({
    channel: 'email', at: `2020-01-0${n}T00:00:00Z`, direction: 'in', subject: `S${n}`,
    parties: [{ address: 'Bo@Example.com', name: 'Bo' }],
  }));
  assert.equal((await run('import_messages', { messages })).added, 3);
  const [found] = (await run('list_conversations', { channel: 'email' })).conversations;
  const page = await run('get_conversation', { id: found.id, limit: 2 });
  assert.deepEqual(page.messages.map((m) => m.subject), ['S2', 'S3']);
  const older = await run('get_conversation', { id: found.id, limit: 2, before: page.before });
  assert.deepEqual([older.messages.map((m) => m.subject), older.before], [['S1'], null]);
});
