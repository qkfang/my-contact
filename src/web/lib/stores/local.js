import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

/** Keeps data in a folder, for development and tests. Without a folder, in memory only. */
export async function localStores(folder) {
  const memory = new Map();
  const fileFolder = folder && path.join(folder, 'files');
  if (folder) await mkdir(fileFolder, { recursive: true });

  const filePath = (key) => path.join(fileFolder, key.replace(/[^a-zA-Z0-9-]/g, '_'));
  const [contacts, tokens, setup, messages] = await Promise.all(
    ['contacts.json', 'tokens.json', 'setup.json', 'messages.json']
      .map((name) => collection(folder && path.join(folder, name))),
  );

  const files = {
    async put(key, buffer) {
      if (folder) await writeFile(filePath(key), buffer);
      else memory.set(key, buffer);
    },
    async open(key) {
      if (!folder) {
        const buffer = memory.get(key);
        return buffer ? { stream: Readable.from([buffer]), length: buffer.length } : null;
      }
      try {
        const { size } = await stat(filePath(key));
        return { stream: createReadStream(filePath(key)), length: size };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async remove(key) {
      if (folder) await rm(filePath(key), { force: true });
      else memory.delete(key);
    },
    async ping() {},
  };

  return { contacts, tokens, setup, messages, files };
}

/** Records that each belong to one owner, saved to a JSON file when a path is given. */
async function collection(dataFile) {
  const records = new Map();
  if (dataFile) {
    try {
      for (const record of JSON.parse(await readFile(dataFile, 'utf8'))) records.set(record.id, record);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  let saving = Promise.resolve();
  const save = () => {
    if (!dataFile) return saving;
    saving = saving.catch(() => {}).then(async () => {
      await writeFile(`${dataFile}.tmp`, JSON.stringify([...records.values()]));
      await rename(`${dataFile}.tmp`, dataFile);
    });
    return saving;
  };
  const owned = (ownerId, id) => (records.get(id)?.ownerId === ownerId ? records.get(id) : null);

  return {
    async list(ownerId, where = {}) {
      return structuredClone([...records.values()].filter((r) => r.ownerId === ownerId
        && Object.entries(where).every(([field, value]) => r[field] === value)));
    },
    async add(record) {
      if (records.has(record.id)) return false;
      records.set(record.id, structuredClone(record));
      await save();
      return true;
    },
    async get(ownerId, id) {
      return structuredClone(owned(ownerId, id));
    },
    async create(record) {
      records.set(record.id, structuredClone(record));
      await save();
      return record;
    },
    async update(ownerId, id, change) {
      const record = owned(ownerId, id);
      if (!record) return null;
      const next = change(structuredClone(record));
      records.set(id, next);
      await save();
      return structuredClone(next);
    },
    async remove(ownerId, id) {
      const record = owned(ownerId, id);
      if (!record) return null;
      records.delete(id);
      await save();
      return record;
    },
    async ping() {},
  };
}
