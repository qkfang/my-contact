import { randomUUID } from 'node:crypto';
import {
  MAX_INTERACTIONS, ValidationError, isValidDate, mergeFields, normalize,
} from './contacts.js';
import { ImageError } from './faces/engine.js';
import { matchFaces } from './faces/match.js';
import { parseContacts, planImport } from './import/index.js';
import { RELATION_TYPES } from '../public/relations.js';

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
const now = () => new Date().toISOString();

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
export function createService({ contacts, files, faces, organiser, log = console }) {
  const removeBlobs = (keys) => pool(keys, (key) =>
    files.remove(key).catch((error) => log.error(`Could not delete the file ${key}.`, error)));
  const blobsOf = (record) => [...(record.files ?? []).map((f) => f.blob), record.photo?.blob].filter(Boolean);

  const get = async (ownerId, id) => {
    const record = typeof id === 'string' && (await contacts.get(ownerId, id));
    if (!record) throw notFound();
    return record;
  };
  const change = async (ownerId, id, edit) => {
    const record = await contacts.update(ownerId, id, (current) => ({ ...edit(current), updatedAt: now() }));
    if (!record) throw notFound();
    return record;
  };
  const list = (ownerId) => contacts.list(ownerId);

  /** Points other people's relations somewhere else, or drops them. */
  const retarget = async (ownerId, from, to) => {
    const gone = new Set(from);
    const affected = (await list(ownerId)).filter((r) => r.relations?.some((e) => gone.has(e.id)));
    await pool(affected, (r) => contacts.update(ownerId, r.id, (current) => {
      const relations = [];
      for (const edge of current.relations) {
        const id = gone.has(edge.id) ? to : edge.id;
        if (id && id !== current.id && !relations.some((e) => e.id === id)) relations.push({ ...edge, id });
      }
      return { ...current, relations, updatedAt: now() };
    }));
  };

  const remove = async (ownerId, id) => {
    const record = await contacts.remove(ownerId, id);
    if (record) await removeBlobs(blobsOf(record));
    return Boolean(record);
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
    remove: async (ownerId, id) => {
      if (!(await remove(ownerId, id))) throw notFound();
      await retarget(ownerId, [id]);
    },

    create: async (ownerId, input) => {
      const fields = normalize(input);
      await organiser.check(ownerId, fields);
      return contacts.create(newRecord(ownerId, fields));
    },

    async update(ownerId, id, input) {
      const fields = normalize(input);
      await organiser.check(ownerId, fields, await get(ownerId, id));
      return change(ownerId, id, (current) => ({ ...current, ...fields }));
    },

    /** Changes only the fields that are given. */
    async patch(ownerId, id, input) {
      const existing = await get(ownerId, id);
      await organiser.check(ownerId, normalize({ ...existing, ...input }), existing);
      return change(ownerId, id, (current) => ({ ...current, ...normalize({ ...current, ...input }) }));
    },

    async bulk(ownerId, action, ids, value) {
      const chosen = idList(ids, 1, 10000);
      const group = typeof value === 'string' ? value.trim().slice(0, 60) : '';
      const same = (g) => g.toLowerCase() === group.toLowerCase();
      // For these two the value is an id, and blank takes the person out.
      const filed = { setFolder: 'folderId', setCategory: 'categoryId' }[action];
      const edits = {
        favorite: (c) => ({ ...c, favorite: true }),
        unfavorite: (c) => ({ ...c, favorite: false }),
        addGroup: (c) => ({ ...c, groups: c.groups.some(same) ? c.groups : [...c.groups, group] }),
        removeGroup: (c) => ({ ...c, groups: c.groups.filter((g) => !same(g)) }),
        setFolder: (c) => ({ ...c, folderId: group || null }),
        setCategory: (c) => ({ ...c, categoryId: group || null }),
      };
      if (action !== 'delete' && !Object.hasOwn(edits, action)) throw new ValidationError('Unknown action.');
      if (action.endsWith('Group') && !group) throw new ValidationError('Enter a group name.');
      if (filed) await organiser.check(ownerId, { [filed]: group || null });

      const changed = [];
      await pool(chosen, async (id) => {
        const done = action === 'delete'
          ? await remove(ownerId, id)
          : await contacts.update(ownerId, id, (c) => ({ ...edits[action](c), updatedAt: now() }));
        if (done) changed.push(id);
      });
      if (action === 'delete') await retarget(ownerId, changed);
      return changed.length;
    },

    // The first person keeps their details and gains what the others have.
    async merge(ownerId, ids) {
      const [keepId, ...otherIds] = idList(ids, 2, 20);
      const others = [];
      for (const id of otherIds) others.push(await get(ownerId, id));
      const merging = new Set([keepId, ...otherIds]);
      let unused = [];
      const merged = await change(ownerId, keepId, (current) => {
        unused = [];
        return others.reduce((target, other) => {
          if (target.photo && other.photo) unused.push(other.photo.blob);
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
        }, current);
      });
      // Their files now belong to the merged record, so only the records are removed.
      for (const id of otherIds) await contacts.remove(ownerId, id);
      await removeBlobs(unused);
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
      await get(ownerId, id);
      await get(ownerId, relatedId);
      await change(ownerId, relatedId, (current) => ({
        ...current, relations: (current.relations ?? []).filter((e) => e.id !== id),
      }));
      return change(ownerId, id, (current) => {
        const relations = (current.relations ?? []).filter((e) => e.id !== relatedId);
        if (relations.length >= MAX_RELATIONS) throw new ValidationError('This person has too many connections.');
        return { ...current, relations: [...relations, { id: relatedId, type }] };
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
      await pool(creates, (planned) => {
        const { related, ...fields } = planned;
        return contacts.create(newRecord(ownerId, fields, ids.get(planned)));
      });
      let updated = 0;
      await pool([...updates], async ([id, list]) => {
        const record = await contacts.update(ownerId, id, (current) => ({
          ...list.reduce(mergeFields, current), updatedAt: now(),
        }));
        if (record) updated++;
      });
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
        ...linked,
      };
    },

    /** Turns "their spouse is Sam" from an import into links, where exactly that name is on file. */
    async linkByName(ownerId, entries) {
      const key = (name) => name.toLowerCase().replace(/\s+/g, ' ').trim();
      const people = await list(ownerId);
      const byName = new Map();
      for (const person of people) {
        for (const name of [person.nickname, person.name]) if (name) byName.set(key(name), person.id);
      }
      const linkedPairs = new Set(people.flatMap((p) => (p.relations ?? []).map((e) => [p.id, e.id].sort().join())));
      const additions = new Map();
      let linked = 0;
      let unmatched = 0;
      for (const { id, related } of entries) {
        for (const { name, type } of related ?? []) {
          const other = byName.get(key(name));
          if (!other) unmatched++;
          if (!id || !other || other === id || linkedPairs.has([id, other].sort().join())) continue;
          linkedPairs.add([id, other].sort().join());
          if (!additions.has(id)) additions.set(id, []);
          additions.get(id).push({ id: other, type });
          linked++;
        }
      }
      await pool([...additions], ([id, edges]) => contacts.update(ownerId, id, (current) => ({
        ...current, relations: [...(current.relations ?? []), ...edges].slice(0, MAX_RELATIONS), updatedAt: now(),
      })));
      return { linked, unmatched };
    },
  };
}
