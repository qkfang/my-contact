import { randomUUID } from 'node:crypto';
import { buffer as readAll } from 'node:stream/consumers';
import {
  ADDED_FIELDS, MAX_INTERACTIONS, ValidationError, isValidDate, labelled, mergeFields, normalize, suggestMerge,
  textList,
} from './contacts.js';
import { ImageError } from './faces/engine.js';
import { matchFaces } from './faces/match.js';
import { parseContacts, planImport } from './import/index.js';
import { RELATION_TYPES, relationLabel } from '../public/relations.js';

const MAX_FILES_PER_CONTACT = 100;
const MAX_FACES_PER_PERSON = 10;
const MAX_RELATIONS = 200;
// Smaller faces are too blurry to recognise anyone by.
const MIN_FACE_SIZE = 40;
export const INTERACTION_TYPES = ['call', 'message', 'meeting', 'email', 'gift', 'note'];
const PHOTO_TYPES = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
  ['image/gif', (b) => b.subarray(0, 4).toString('latin1') === 'GIF8'],
  ['image/webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const notFound = () => new HttpError(404, 'Not found.');
const personKey = (name) => name.toLowerCase().replace(/\s+/g, ' ').trim();
/** The full name and each nickname, which is how others may refer to someone. */
const namesOf = (person) => [...(person.nickname ?? '').split(/[,，]/), person.name].map(personKey).filter(Boolean);
const now = () => new Date().toISOString();
// The time of the last change is also a record's version, so it moves on every time.
const after = (previous) => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();

/** A save that says which version it was made from is refused when there is a newer one. */
function checkVersion(version, current) {
  if (version !== undefined && version !== current.updatedAt) {
    throw new HttpError(409, 'This person was changed somewhere else. Reload the page to see the latest version.');
  }
}

/** Runs work on a few items at a time, so a large import does not flood the database. */
async function pool(items, work, size = 8) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

function newRecord(ownerId, fields, id = randomUUID()) {
  const time = now();
  return {
    id, ownerId, ...fields,
    relations: [], interactions: [], files: [], faces: [], photo: null, createdAt: time, updatedAt: time,
  };
}

function idList(value, min, max) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new ValidationError('Choose some people.');
  const ids = [...new Set(value)];
  if (ids.length < min || ids.length > max) throw new ValidationError(`Choose ${min} to ${max} people.`);
  return ids;
}

function interaction({ date, type, note }) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
  if (!match || !isValidDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    throw new ValidationError('Enter the date as YYYY-MM-DD.');
  }
  if (!INTERACTION_TYPES.includes(type)) throw new ValidationError(`What happened must be one of ${INTERACTION_TYPES.join(', ')}.`);
  return { id: randomUUID(), date, type, note: String(note ?? '').trim().slice(0, 2000) };
}

const addInteractionTo = (record, entry) => {
  if (record.interactions.length >= MAX_INTERACTIONS) throw new ValidationError('This timeline is full.');
  return { ...record, interactions: [...record.interactions, entry] };
};

/** Everything that can be done with one user's people, for both the web page and MCP. */
export function createService({ contacts, files, faces, organiser, audit, log = console }) {
  const removeBlobs = (keys) => pool(keys, (key) =>
    files.remove(key).catch((error) => log.error(`Could not delete the file ${key}.`, error)));
  const blobsOf = (record) => [...(record.files ?? []).map((f) => f.blob), record.photo?.blob].filter(Boolean);

  // Someone in Trash is treated as gone by everything except Trash itself.
  const get = async (ownerId, id, { trashed = false } = {}) => {
    const record = typeof id === 'string' && (await contacts.get(ownerId, id));
    if (!record || (record.trashedAt && !trashed)) throw notFound();
    return record;
  };
  const change = async (ownerId, id, edit) => {
    const record = await contacts.update(ownerId, id, (current) => {
      if (current.trashedAt) throw notFound();
      return { ...edit(current), updatedAt: after(current.updatedAt) };
    });
    if (!record) throw notFound();
    return record;
  };
  const list = async (ownerId) => {
    const all = await contacts.list(ownerId);
    const trashed = new Set(all.filter((r) => r.trashedAt).map((r) => r.id));
    return all.filter((r) => !trashed.has(r.id))
      .map((r) => ({ ...r, relations: (r.relations ?? []).filter((e) => !trashed.has(e.id)) }));
  };
  const toTrash = (current) => ({ ...current, trashedAt: now(), updatedAt: after(current.updatedAt) });

  /** Drops everyone's links to people who are gone, or adds the same links to who they were merged into. */
  const retarget = async (ownerId, from, to) => {
    const gone = new Set(from);
    const affected = (await contacts.list(ownerId))
      .filter((r) => !gone.has(r.id) && r.relations?.some((e) => gone.has(e.id)));
    await pool(affected, (r) => contacts.update(ownerId, r.id, (current) => {
      // Links to a merged person stay, so that restoring them brings the links back.
      const relations = to ? [...current.relations] : current.relations.filter((e) => !gone.has(e.id));
      if (to && current.id !== to && !relations.some((e) => e.id === to)) {
        relations.push({ ...current.relations.find((e) => gone.has(e.id)), id: to });
      }
      return { ...current, relations, updatedAt: after(current.updatedAt) };
    }));
  };

  /** Copies the blobs of file or photo entries to another person, noting what was written. */
  const copyBlobs = async (ownerId, id, entries, written) => {
    const copies = [];
    for (const entry of entries) {
      const source = await files.open(entry.blob);
      if (!source) continue;
      const blob = `${ownerId}/${id}/${randomUUID()}`;
      await files.put(blob, await readAll(source.stream), entry.contentType);
      written.push(blob);
      copies.push({ ...entry, blob });
    }
    return copies;
  };

  /** Links and learned faces stay with the original, so that maps and photo matching are not doubled. */
  const duplicate = async (ownerId, record) => {
    const id = randomUUID();
    const written = [];
    const suffix = ' (copy)';
    const fields = normalize({ ...record, name: `${record.name.slice(0, 200 - suffix.length)}${suffix}` });
    try {
      const attached = await copyBlobs(ownerId, id, record.files ?? [], written);
      const [photo = null] = await copyBlobs(ownerId, id, record.photo ? [record.photo] : [], written);
      await contacts.create({
        ...newRecord(ownerId, fields, id), interactions: record.interactions ?? [], files: attached, photo,
      });
    } catch (error) {
      await removeBlobs(written);
      throw error;
    }
  };

  const requireFaces = async () => {
    if (!faces || !(await faces.available())) throw new HttpError(503, 'Face recognition is not set up on this server.');
  };

  const faceEntry = (descriptor, source) => ({ id: randomUUID(), descriptor, source, createdAt: now() });
  const keepFaces = (list) => {
    const photo = list.filter((f) => f.source === 'photo');
    return [...photo, ...list.filter((f) => f.source !== 'photo').slice(-(MAX_FACES_PER_PERSON - photo.length))];
  };

  /** Learns a person's face from their photo, when it is clear whose face that is. */
  const faceInPhoto = async (buffer) => {
    if (!faces || !(await faces.available())) return { status: 'unavailable' };
    try {
      const found = (await faces.detect(buffer)).sort((a, b) => b.size - a.size);
      if (!found.length) return { status: 'none' };
      if (found[1] && found[1].size > found[0].size * 0.7) return { status: 'several' };
      if (found[0].size < MIN_FACE_SIZE) return { status: 'small' };
      return { status: 'learned', descriptor: found[0].descriptor };
    } catch (error) {
      if (!(error instanceof ImageError)) log.error('Face detection failed.', error);
      return { status: 'none' };
    }
  };

  return {
    list,
    get,
    /** Who changed the person, and how, the latest first. */
    history: async (ownerId, id) => {
      await get(ownerId, id, { trashed: true });
      return audit.history(ownerId, id);
    },
    folders: async (ownerId) => (await organiser.setup(ownerId)).folders,
    addFolder: async (ownerId, input) => (await organiser.add(ownerId, 'folders', input)).folders.at(-1),
    /** Those in Trash, the latest first. */
    trash: async (ownerId) => (await contacts.list(ownerId)).filter((r) => r.trashedAt)
      .sort((a, b) => b.trashedAt.localeCompare(a.trashedAt)),
    /** Moves to Trash. */
    remove: async (ownerId, id) => {
      await change(ownerId, id, toTrash);
    },

    create: async (ownerId, input) => {
      const fields = normalize(input);
      await organiser.check(ownerId, fields);
      return contacts.create(newRecord(ownerId, fields));
    },

    async update(ownerId, id, input) {
      const existing = await get(ownerId, id);
      await organiser.check(ownerId, normalize(input, existing), existing);
      return change(ownerId, id, (current) => {
        checkVersion(input.version, current);
        // Clients that do not know about archiving, review or the newer fields leave them as they were.
        const kept = ['archived', 'review', ...ADDED_FIELDS]
          .filter((field) => input[field] === undefined && current[field] !== undefined)
          .map((field) => [field, current[field]]);
        return { ...current, ...normalize(input, current), ...Object.fromEntries(kept) };
      });
    },

    /** Changes only the fields that are given. */
    async patch(ownerId, id, input) {
      const existing = await get(ownerId, id);
      await organiser.check(ownerId, normalize({ ...existing, ...input }, existing), existing);
      return change(ownerId, id, (current) => {
        checkVersion(input.version, current);
        return { ...current, ...normalize({ ...current, ...input }, current) };
      });
    },

    /** Says how many people were changed, and how many of those chosen were not. */
    async bulk(ownerId, action, ids, value) {
      const chosen = idList(ids, 1, 10000);
      const id = typeof value === 'string' ? value.trim().slice(0, 60) : '';
      const groups = textList(Array.isArray(value) ? value : String(value ?? '').split(/[,;，]/), 60);
      const named = new Set(groups.map((g) => g.toLowerCase()));
      // For these the value holds ids, and blank takes the person out. "file" keeps what it does not name.
      const filing = {
        setFolder: { folderId: id || null },
        setCategory: { categoryId: id || null },
        file: Object.fromEntries(['folderId', 'categoryId']
          .filter((field) => value?.[field] !== undefined).map((field) => [field, value[field] || null])),
      }[action];
      const edits = {
        favorite: () => ({ favorite: true }),
        unfavorite: () => ({ favorite: false }),
        review: () => ({ review: true }),
        unreview: () => ({ review: false }),
        addGroup: (c) => ({ groups: textList([...c.groups, ...groups], 60) }),
        removeGroup: (c) => ({ groups: c.groups.filter((g) => !named.has(g.toLowerCase())) }),
        setFolder: () => filing,
        setCategory: () => filing,
        file: () => filing,
        delete: () => ({ trashedAt: now() }),
        restore: () => ({ trashedAt: null }),
      };
      if (!['duplicate', 'purge'].includes(action) && !Object.hasOwn(edits, action)) {
        throw new ValidationError('Unknown action.');
      }
      if (action.endsWith('Group') && !groups.length) throw new ValidationError('Enter a group name.');
      if (filing) {
        if (!Object.keys(filing).length) throw new ValidationError('Choose a folder or a category.');
        await organiser.check(ownerId, filing);
      }

      // Only these two apply to what is in Trash, and they apply to nothing else.
      const inTrash = action === 'restore' || action === 'purge';
      const done = [];
      await pool(chosen, async (personId) => {
        const record = await contacts.get(ownerId, personId);
        if (!record || Boolean(record.trashedAt) !== inTrash) return;
        if (action === 'duplicate') {
          await duplicate(ownerId, record);
        } else if (action === 'purge') {
          await contacts.remove(ownerId, personId);
          await removeBlobs(blobsOf(record));
        } else {
          const same = Object.entries(edits[action](record))
            .every(([field, next]) => JSON.stringify(record[field] ?? null) === JSON.stringify(next));
          if (same) return;
          await contacts.update(ownerId, personId,
            (current) => ({ ...current, ...edits[action](current), updatedAt: after(current.updatedAt) }));
        }
        done.push(personId);
      });
      if (action === 'purge') await retarget(ownerId, done);
      return { changed: done.length, unchanged: chosen.length - done.length };
    },

    /** What merging would give, for review. Nothing is changed. */
    async previewMerge(ownerId, ids) {
      const chosen = [];
      for (const id of idList(ids, 2, 20)) chosen.push(await get(ownerId, id));
      return suggestMerge(chosen);
    },

    // The first person keeps their details and gains what the others have. The others go to Trash.
    // Fields that are given replace the combined ones. Versions say which records they were made from.
    async merge(ownerId, ids, { fields, versions } = {}) {
      const [keepId, ...otherIds] = idList(ids, 2, 20);
      const keeper = await get(ownerId, keepId);
      const others = [];
      for (const id of otherIds) others.push(await get(ownerId, id));
      for (const record of [keeper, ...others]) checkVersion(versions?.[record.id], record);
      // Refused before any file is copied.
      if (fields) await organiser.check(ownerId, normalize({ ...keeper, ...fields }, keeper), keeper);
      const merging = new Set([keepId, ...otherIds]);
      const written = [];
      let merged;
      try {
        // Those going to Trash keep their files, so that they can be restored. The kept person gets copies.
        const sources = [];
        let needsPhoto = !keeper.photo;
        for (const other of others) {
          const [photo = null] = await copyBlobs(ownerId, keepId, needsPhoto && other.photo ? [other.photo] : [], written);
          if (photo) needsPhoto = false;
          sources.push({ ...other, photo, files: await copyBlobs(ownerId, keepId, other.files, written) });
        }
        const combine = (target, other) => {
          const relations = [...(target.relations ?? []), ...(other.relations ?? [])]
            .filter((e, i, all) => !merging.has(e.id) && all.findIndex((o) => o.id === e.id) === i);
          // A face stays tied to its photo only when that photo is the one kept.
          const adopted = !target.photo && other.photo;
          const otherFaces = (other.faces ?? []).map((f) => (adopted ? f : { ...f, source: 'tagged' }));
          return {
            ...mergeFields(target, other),
            relations,
            interactions: [...target.interactions, ...other.interactions].slice(-MAX_INTERACTIONS),
            files: [...target.files, ...other.files],
            faces: keepFaces([...(target.faces ?? []), ...otherFaces]),
            photo: target.photo ?? other.photo,
          };
        };
        merged = await change(ownerId, keepId, (current) => {
          checkVersion(versions?.[keepId], current);
          const combined = sources.reduce(combine, current);
          return fields ? { ...combined, ...normalize({ ...combined, ...fields }, current) } : combined;
        });
      } catch (error) {
        await removeBlobs(written);
        throw error;
      }
      for (const id of otherIds) await contacts.update(ownerId, id, toTrash);
      await retarget(ownerId, otherIds, keepId);
      return merged;
    },

    addInteraction(ownerId, id, input) {
      const entry = interaction(input);
      return change(ownerId, id, (current) => addInteractionTo(current, entry));
    },

    removeInteraction: (ownerId, id, entryId) => change(ownerId, id, (current) => ({
      ...current, interactions: current.interactions.filter((i) => i.id !== entryId),
    })),

    /** Records that relatedId is the person's <type>. It replaces any link between the two. */
    async relate(ownerId, id, relatedId, type) {
      if (!Object.hasOwn(RELATION_TYPES, type)) throw new ValidationError('Choose how they are related.');
      if (id === relatedId) throw new ValidationError('Choose someone else.');
      const mine = new Set(namesOf(await get(ownerId, id)));
      const theirs = new Set(namesOf(await get(ownerId, relatedId)));
      // A name that was waiting for the person is now a link.
      const without = (record, names) => (record.relatedNames ?? []).filter((r) => !names.has(personKey(r.value)));
      await change(ownerId, relatedId, (current) => ({
        ...current,
        relations: (current.relations ?? []).filter((e) => e.id !== id),
        relatedNames: without(current, mine),
      }));
      return change(ownerId, id, (current) => {
        const relations = (current.relations ?? []).filter((e) => e.id !== relatedId);
        if (relations.length >= MAX_RELATIONS) throw new ValidationError('This person has too many connections.');
        return { ...current, relations: [...relations, { id: relatedId, type }], relatedNames: without(current, theirs) };
      });
    },

    async unrelate(ownerId, id, relatedId) {
      await get(ownerId, id);
      await contacts.update(ownerId, relatedId, (current) => ({
        ...current, relations: (current.relations ?? []).filter((e) => e.id !== id), updatedAt: now(),
      }));
      return change(ownerId, id, (current) => ({
        ...current, relations: (current.relations ?? []).filter((e) => e.id !== relatedId),
      }));
    },

    async addFiles(ownerId, id, uploads) {
      if (!uploads?.length) throw new ValidationError('Choose a file.');
      const existing = await get(ownerId, id);
      const full = (record) => record.files.length + uploads.length > MAX_FILES_PER_CONTACT;
      const tooMany = () => new ValidationError(`A person can have ${MAX_FILES_PER_CONTACT} files.`);
      if (full(existing)) throw tooMany();

      const added = uploads.map((file) => {
        const fileId = randomUUID();
        return {
          entry: {
            id: fileId,
            name: file.name.slice(0, 255),
            size: file.buffer.length,
            contentType: file.contentType,
            uploadedAt: now(),
            blob: `${ownerId}/${existing.id}/${fileId}`,
          },
          buffer: file.buffer,
        };
      });
      try {
        for (const { entry, buffer } of added) await files.put(entry.blob, buffer, entry.contentType);
        return await change(ownerId, existing.id, (current) => {
          if (full(current)) throw tooMany();
          return { ...current, files: [...current.files, ...added.map((a) => a.entry)] };
        });
      } catch (error) {
        await removeBlobs(added.map((a) => a.entry.blob));
        throw error;
      }
    },

    async getFile(ownerId, id, fileId) {
      const file = (await get(ownerId, id)).files.find((f) => f.id === fileId);
      if (!file) throw notFound();
      return file;
    },

    async removeFile(ownerId, id, fileId) {
      const file = await this.getFile(ownerId, id, fileId);
      const record = await change(ownerId, id, (current) => ({
        ...current, files: current.files.filter((f) => f.id !== file.id),
      }));
      await removeBlobs([file.blob]);
      return record;
    },

    async openBlob(key) {
      const blob = await files.open(key);
      if (!blob) throw notFound();
      return blob;
    },

    /** Saves the photo, and learns the face in it. */
    async setPhoto(ownerId, id, buffer) {
      const contentType = buffer && PHOTO_TYPES.find(([, matches]) => matches(buffer))?.[0];
      if (!contentType) throw new ValidationError('Choose a JPEG, PNG, GIF or WebP picture.');
      const existing = await get(ownerId, id);
      const face = await faceInPhoto(buffer);
      const photoId = randomUUID();
      const photo = { id: photoId, contentType, blob: `${ownerId}/${existing.id}/${photoId}` };
      await files.put(photo.blob, buffer, contentType);
      let previous;
      let record;
      try {
        record = await change(ownerId, existing.id, (current) => {
          previous = current.photo?.blob;
          const others = (current.faces ?? []).filter((f) => f.source !== 'photo');
          const learned = face.descriptor ? [faceEntry(face.descriptor, 'photo')] : [];
          return { ...current, photo, faces: keepFaces([...learned, ...others]) };
        });
      } catch (error) {
        await removeBlobs([photo.blob]);
        throw error;
      }
      if (previous) await removeBlobs([previous]);
      return { record, face: face.status };
    },

    async removePhoto(ownerId, id) {
      let previous;
      const record = await change(ownerId, id, (current) => {
        previous = current.photo?.blob;
        return { ...current, photo: null, faces: (current.faces ?? []).filter((f) => f.source !== 'photo') };
      });
      if (previous) await removeBlobs([previous]);
      return record;
    },

    /** Names the people in a picture. Nothing is saved. */
    async identify(ownerId, buffer) {
      await requireFaces();
      if (!buffer) throw new ValidationError('Choose a picture.');
      const found = await faces.detect(buffer);
      const people = await list(ownerId);
      return { faces: matchFaces(found, people), known: people.filter((p) => p.faces?.length).length };
    },

    /** Learns that one face in a picture belongs to a person. */
    async learnFace(ownerId, id, buffer, index) {
      await requireFaces();
      if (!buffer) throw new ValidationError('Choose a picture.');
      await get(ownerId, id);
      const found = await faces.detect(buffer);
      if (!found.length) throw new ValidationError('No face was found in that picture.');
      if (index === undefined && found.length > 1) throw new ValidationError('Several faces were found. Choose one.');
      const face = found[index ?? 0];
      if (!face) throw new ValidationError('That face is not in the picture.');
      if (face.size < MIN_FACE_SIZE) throw new ValidationError('That face is too small to learn from.');
      return change(ownerId, id, (current) => ({
        ...current, faces: keepFaces([...(current.faces ?? []), faceEntry(face.descriptor, 'tagged')]),
      }));
    },

    forgetFaces: (ownerId, id) => change(ownerId, id, (current) => ({ ...current, faces: [] })),

    /** Keeps a photo with everyone in it, and logs that you met. */
    async saveMoment(ownerId, ids, upload, { date, note }) {
      const chosen = idList(ids, 1, 30);
      interaction({ date, type: 'meeting', note });
      for (const id of chosen) await get(ownerId, id);
      for (const id of chosen) {
        if (upload) await this.addFiles(ownerId, id, [upload]);
        await change(ownerId, id, (current) => addInteractionTo(current, interaction({ date, type: 'meeting', note })));
      }
      return chosen.length;
    },

    async previewImport(ownerId, buffer, mode = 'skip') {
      if (!buffer) throw new ValidationError('Choose a CSV, Excel or vCard file.');
      if (!['skip', 'merge', 'add'].includes(mode)) throw new ValidationError('Unknown import option.');
      const parsed = await parseContacts(buffer);
      return { ...parsed, ...planImport(await list(ownerId), parsed.contacts, mode) };
    },

    async import(ownerId, buffer, mode = 'skip') {
      const { contacts: incoming, creates, updates, targets, unreadable } = await this.previewImport(ownerId, buffer, mode);
      const ids = new Map(creates.map((planned) => [planned, randomUUID()]));
      const pictures = new Map();
      await pool(creates, async (planned) => {
        const { related, photo, ...fields } = planned;
        await contacts.create(newRecord(ownerId, fields, ids.get(planned)));
        if (photo) pictures.set(ids.get(planned), photo);
      });
      let updated = 0;
      await pool([...updates], async ([id, list]) => {
        const record = await contacts.update(ownerId, id, (current) => ({
          // The picture is stored on its own, and is not one of the merged fields.
          ...list.reduce(mergeFields, current), updatedAt: now(),
        }));
        if (!record) return;
        updated++;
        const photo = !record.photo && list.find((c) => c.photo)?.photo;
        if (photo) pictures.set(id, photo);
      });
      let photos = 0;
      // One at a time, as each picture is searched for a face.
      for (const [id, photo] of pictures) {
        try {
          await this.setPhoto(ownerId, id, photo);
          photos++;
        } catch (error) {
          if (!(error instanceof ValidationError)) log.error('Could not save an imported photo.', error);
        }
      }
      const linked = await this.linkByName(ownerId, incoming.map((contact, i) => ({
        id: targets[i].id ?? ids.get(targets[i]),
        related: mode === 'skip' && targets[i].id ? [] : contact.related,
      })));
      const merged = [...updates.values()].reduce((sum, list) => sum + list.length, 0);
      return {
        created: creates.length,
        updated,
        skipped: incoming.length - creates.length - merged,
        unreadable,
        ...(photos && { photos }),
        ...linked,
      };
    },

    /**
     * Turns "their spouse is Sam" from an import into links, where exactly that name is on file.
     * Names that are not on file are kept with the person.
     */
    async linkByName(ownerId, entries) {
      const people = await list(ownerId);
      const byName = new Map();
      for (const person of people) {
        for (const name of namesOf(person)) byName.set(name, person.id);
      }
      const linkedPairs = new Set(people.flatMap((p) => (p.relations ?? []).map((e) => [p.id, e.id].sort().join())));
      const additions = new Map();
      const additionsFor = (id) => {
        if (!additions.has(id)) additions.set(id, { relations: [], relatedNames: [] });
        return additions.get(id);
      };
      let linked = 0;
      let unmatched = 0;
      for (const { id, related } of entries) {
        for (const { name, type, label } of related ?? []) {
          const other = byName.get(personKey(name));
          if (!other) {
            unmatched++;
            if (id) additionsFor(id).relatedNames.push({ label: label ?? relationLabel(type).toLowerCase(), value: name });
          }
          if (!id || !other || other === id || linkedPairs.has([id, other].sort().join())) continue;
          linkedPairs.add([id, other].sort().join());
          additionsFor(id).relations.push({ id: other, type });
          linked++;
        }
      }
      await pool([...additions], ([id, added]) => contacts.update(ownerId, id, (current) => ({
        ...current,
        relations: [...(current.relations ?? []), ...added.relations].slice(0, MAX_RELATIONS),
        relatedNames: labelled([...(current.relatedNames ?? []), ...added.relatedNames], 'relatedNames'),
        updatedAt: now(),
      })));
      return { linked, unmatched };
    },
  };
}
