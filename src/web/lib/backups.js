// Backups of everything that one user keeps here, as ZIP files stored with their photos and files.
// Face descriptions and access tokens are left out, as they never leave the server.
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer as readAll } from 'node:stream/consumers';
import { ValidationError } from './contacts.js';
import { HttpError } from './service.js';
import { zip } from './zip.js';

export const MAX_BACKUPS = 10;
// When it was made, in UTC, and a few random characters, such as 20270101T054249Z-1a2b3c.
const ID = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-[0-9a-f]{6}$/;

const notFound = () => new HttpError(404, 'Not found.');
const newId = (time) => `${time.toISOString().replace(/\.\d+|[-:]/g, '')}-${randomBytes(3).toString('hex')}`;

/** A record as a backup keeps it: without its owner, face descriptions or the fields the database adds. */
const clean = ({ ownerId, faces, ...record }) =>
  Object.fromEntries(Object.entries(record).filter(([field]) => !field.startsWith('_')));

export function createBackups({ contacts, setup, messages, audit, files }) {
  const folder = (ownerId) => `${ownerId}/backups/`;
  // Where a photo or file is in the ZIP file: its name in storage, without the owner.
  const pathOf = (ownerId, key) => `files/${key.startsWith(`${ownerId}/`) ? key.slice(ownerId.length + 1) : key}`;
  // One at a time for each user, as a backup copies every photo and file.
  const running = new Set();

  /** The latest first. */
  const list = async (ownerId) => (await files.list(folder(ownerId)))
    .map(({ key, size }) => ({ id: key.slice(folder(ownerId).length), size }))
    .filter(({ id }) => ID.test(id))
    .map((backup) => ({ ...backup, createdAt: backup.id.replace(ID, '$1-$2-$3T$4:$5:$6Z') }))
    .sort((a, b) => b.id.localeCompare(a.id));

  const keyOf = async (ownerId, id) => {
    if (!ID.test(id) || !(await list(ownerId)).some((backup) => backup.id === id)) throw notFound();
    return `${folder(ownerId)}${id}`;
  };

  /** Reads the records, then writes the ZIP file with one photo or file in memory at a time. */
  async function write(ownerId, key, time) {
    const [people, settings, conversations, changes] = await Promise.all([
      contacts.list(ownerId), setup.get(ownerId, ownerId), messages.list(ownerId), audit.list(ownerId),
    ]);
    // The blob of a photo or file names its place in the ZIP file.
    const moved = (entry) => ({ ...entry, blob: pathOf(ownerId, entry.blob) });
    const { id: _, ...choices } = clean(settings ?? {});
    const backup = {
      app: 'my-contact',
      version: 1,
      createdAt: time.toISOString(),
      people: people.map((p) => ({ ...clean(p), files: (p.files ?? []).map(moved), photo: p.photo && moved(p.photo) })),
      setup: choices,
      messages: conversations.map(clean),
      log: changes.map(clean),
    };
    const blobs = new Set(people.flatMap((p) => [...(p.files ?? []), p.photo].filter(Boolean).map((entry) => entry.blob)));

    let saved = 0;
    async function* entries() {
      yield { name: 'backup.json', data: Buffer.from(JSON.stringify(backup, null, 2)), compress: true };
      for (const blob of blobs) {
        const found = await files.open(blob);
        if (!found) continue;
        saved++;
        yield { name: pathOf(ownerId, blob), data: await readAll(found.stream) };
      }
    }
    // Not in object mode, so that the stream waits while a large file is sent, rather than reading more.
    await files.put(key, Readable.from(zip(entries(), time), { objectMode: false }), 'application/zip');
    return { people: people.length, files: saved };
  }

  return {
    list,

    async create(ownerId) {
      if (running.has(ownerId)) throw new HttpError(409, 'A backup is already being made.');
      running.add(ownerId);
      try {
        if ((await list(ownerId)).length >= MAX_BACKUPS) {
          throw new ValidationError(`Delete a backup before making another. Up to ${MAX_BACKUPS} are kept.`);
        }
        const time = new Date();
        const id = newId(time);
        return { id, ...(await write(ownerId, `${folder(ownerId)}${id}`, time)) };
      } finally {
        running.delete(ownerId);
      }
    },

    /** The ZIP file, to download. */
    async open(ownerId, id) {
      const found = await files.open(await keyOf(ownerId, id));
      if (!found) throw notFound();
      return { ...found, name: `my-contact-backup-${id.slice(0, 16)}.zip` };
    },

    async remove(ownerId, id) {
      await files.remove(await keyOf(ownerId, id));
    },
  };
}
