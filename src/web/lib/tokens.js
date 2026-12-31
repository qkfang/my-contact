import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ValidationError } from './contacts.js';

const MAX_TOKENS = 20;
export const TOKEN_DAYS = [7, 30, 90, 365];
const hash = (token) => createHash('sha256').update(token).digest('hex');
const publicFields = ({ id, key, name, scope, createdAt, expiresAt, lastUsedAt }) =>
  ({ id: key, name, scope, createdAt, expiresAt, lastUsedAt });

/**
 * Personal access tokens for AI agents. Only a hash is stored. The token carries its
 * owner's ID, so that it can be looked up in their partition. `local` is a fixed
 * { token, ownerId } for testing on this computer, which is not stored.
 */
export function createTokens(store, local) {
  return {
    async list(ownerId) {
      return (await store.list(ownerId)).map(publicFields).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async create(ownerId, { name, scope = 'read', days = 90 } = {}) {
      const label = String(name ?? '').trim().slice(0, 60);
      if (!label) throw new ValidationError('Give the token a name.');
      if (!['read', 'write'].includes(scope)) throw new ValidationError('Choose read or read and write.');
      if (!TOKEN_DAYS.includes(days)) throw new ValidationError(`Choose ${TOKEN_DAYS.join(', ')} days.`);
      if ((await store.list(ownerId)).length >= MAX_TOKENS) throw new ValidationError('Revoke a token before adding another.');
      const token = `mct_${Buffer.from(ownerId).toString('base64url')}.${randomBytes(32).toString('base64url')}`;
      const time = Date.now();
      const record = {
        id: hash(token),
        ownerId,
        // What the web page uses to revoke it, so the hash never leaves the server.
        key: randomUUID(),
        name: label,
        scope,
        createdAt: new Date(time).toISOString(),
        expiresAt: new Date(time + days * 86400000).toISOString(),
        lastUsedAt: null,
      };
      await store.create(record);
      return { token, ...publicFields(record) };
    },

    async revoke(ownerId, key) {
      const record = (await store.list(ownerId)).find((r) => r.key === key);
      return Boolean(record && (await store.remove(ownerId, record.id)));
    },

    async verify(token) {
      if (local?.token && token && hash(token) === hash(local.token)) {
        const expiresAt = new Date(Date.now() + 86400000).toISOString();
        return { ownerId: local.ownerId, name: 'Local testing', scope: 'write', expiresAt };
      }
      const match = /^mct_([A-Za-z0-9_-]{1,200})\.[A-Za-z0-9_-]{43}$/.exec(token ?? '');
      if (!match) return null;
      const ownerId = Buffer.from(match[1], 'base64url').toString();
      const record = await store.get(ownerId, hash(token));
      if (!record || Date.parse(record.expiresAt) < Date.now()) return null;
      // Written at most hourly, to keep the cost of each call low.
      if (!record.lastUsedAt || Date.now() - Date.parse(record.lastUsedAt) > 3600000) {
        await store.update(ownerId, record.id, (r) => ({ ...r, lastUsedAt: new Date().toISOString() }));
      }
      return { ownerId, name: record.name, scope: record.scope, expiresAt: record.expiresAt };
    },
  };
}
