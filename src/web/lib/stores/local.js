import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer as readAll } from 'node:stream/consumers';

/** Keeps data in a folder, for development and tests. Without a folder, in memory only. */
export async function localStores(folder) {
  const memory = new Map();
  const fileFolder = folder && path.join(folder, 'files');
  if (folder) await mkdir(fileFolder, { recursive: true });

  const flat = (key) => key.replace(/[^a-zA-Z0-9-]/g, '_');
  const filePath = (key) => path.join(fileFolder, flat(key));
  const [contacts, tokens, setup, messages, audit] = await Promise.all(
    ['contacts.json', 'tokens.json', 'setup.json', 'messages.json', 'audit.json']
      .map((name) => collection(folder && path.join(folder, name))),
  );

  const files = {
    /** Saves a Buffer, or a stream such as a backup. */
    async put(key, data) {
      if (!folder) {
        memory.set(key, Buffer.isBuffer(data) ? data : await readAll(data));
        return;
      }
      // Written under another name first, so that a stream that fails leaves nothing behind.
      const partial = `${filePath(key)}.tmp`;
      try {
        await writeFile(partial, data);
        await rename(partial, filePath(key));
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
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
    /** The keys that start with `prefix`, and their sizes. */
    async list(prefix) {
      if (!folder) return [...memory].filter(([key]) => key.startsWith(prefix)).map(([key, buffer]) => ({ key, size: buffer.length }));
      const start = flat(prefix);
      const found = [];
      for (const name of await readdir(fileFolder)) {
        const rest = name.slice(start.length);
        // Names are flattened on disk, so only an ending of letters, digits and hyphens is known to be as it was.
        if (!name.startsWith(start) || !/^[a-zA-Z0-9-]+$/.test(rest)) continue;
        found.push({ key: prefix + rest, size: (await stat(path.join(fileFolder, name))).size });
      }
      return found;
    },
    async ping() {},
  };

  return { contacts, tokens, setup, messages, audit, files };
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
