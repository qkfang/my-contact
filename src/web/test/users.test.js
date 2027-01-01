import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUserDirectory } from '../lib/users.js';
import { start } from './helpers.js';

function fakes({ failures = 0, takenCodes = 0 } = {}) {
  const saved = new Map();
  const setUps = [];
  const records = {
    read: async (id) => saved.get(id) ?? null,
    async create(record) {
      if (takenCodes-- > 0 || saved.has(record.id)) return false;
      saved.set(record.id, record);
      return true;
    },
    replace: async (record) => saved.set(record.id, record),
  };
  const setUp = async (space) => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (failures-- > 0) throw new Error('No access yet.');
    setUps.push(space.id);
  };
  return { saved, setUps, records, setUp };
}

test('each user is registered once, with containers of their own', async () => {
  const fake = fakes({ takenCodes: 1 });
  const users = createUserDirectory(fake);
  assert.equal(await users.find('one'), null);

  const spaces = await Promise.all([1, 2, 3].map(() => users.register('one')));
  const other = await users.register('two');

  const { code } = spaces[0];
  assert.match(code, /^[a-z0-9]{6}$/);
  assert.ok(spaces.every((s) => s.peopleContainer === `${code}-people` && s.blobContainer === `${code}-files`));
  assert.notEqual(other.code, code);
  assert.deepEqual(fake.setUps, ['one', 'two']);

  // After a restart, the record is enough.
  assert.equal((await createUserDirectory(fake).register('one')).code, code);
  assert.equal(fake.setUps.length, 2);
});

test('a failed registration is finished later with the same names', async () => {
  const fake = fakes({ failures: 1 });
  const users = createUserDirectory(fake);

  await assert.rejects(users.register('one'), /No access yet/);
  const reserved = fake.saved.get('one');
  assert.equal(await users.find('one'), null);
  assert.equal((await users.register('one')).code, reserved.code);
  assert.equal((await users.find('one')).ready, true);
});

test('someone registered earlier gets the containers added since', async () => {
  const fake = fakes();
  fake.saved.set('old', { id: 'old', code: 'abc123', ready: true });
  const added = [];
  const users = createUserDirectory({ ...fake, addContainers: async (names) => added.push(...names) });

  assert.equal((await users.find('old')).messagesContainer, undefined);
  assert.equal((await users.register('old')).messagesContainer, 'abc123-messages');
  await users.register('old');
  assert.deepEqual([added, fake.setUps], [['abc123-messages', 'abc123-audit'], []]);
});

test('signing in registers a user, and an access token does not', async (t) => {
  const registered = [];
  const users = { register: async (id) => registered.push(id) };
  const { call, close } = await start({}, undefined, users);
  t.after(close);

  const forged = `mct_${Buffer.from('stranger').toString('base64url')}.${'a'.repeat(43)}`;
  const agent = await call('/mcp', { method: 'POST', body: {}, headers: { authorization: `Bearer ${forged}` } });
  assert.equal(agent.status, 401);
  assert.deepEqual(registered, []);

  assert.equal((await call('/api/contacts')).status, 200);
  assert.deepEqual(registered, ['local']);
});
