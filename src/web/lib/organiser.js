import { randomUUID } from 'node:crypto';
import { remember } from './audit.js';
import { ValidationError } from './contacts.js';
import { COLOURS, descendants } from '../public/organise.js';

const LIMITS = { categories: 200, folders: 500 };
const NAMES = { categories: 'category', folders: 'folder' };

export class NotFoundError extends Error {
  status = 404;
  expose = true;
}

// `me` is the contact who is the user.
const publicSetup = (record) => ({
  categories: record?.categories ?? [], folders: record?.folders ?? [], me: record?.me ?? null,
});

/** Creates or changes one category or folder in place. */
function edit(setup, list, id, input) {
  const items = setup[list];
  let item = items.find((i) => i.id === id);
  if (id && !item) throw new NotFoundError('Not found.');
  if (!item && items.length >= LIMITS[list]) throw new ValidationError(`You can have ${LIMITS[list]} of these.`);

  let parentId = item?.parentId ?? null;
  if (list === 'folders') {
    if (input?.parentId !== undefined) parentId = input.parentId || null;
    if (parentId && !items.some((f) => f.id === parentId)) throw new ValidationError('That folder no longer exists.');
    if (item && parentId && descendants(items, item.id).has(parentId)) {
      throw new ValidationError('A folder cannot be moved inside itself.');
    }
  }

  const given = input?.name ?? item?.name;
  const name = typeof given === 'string' ? given.trim().slice(0, list === 'folders' ? 100 : 60) : '';
  if (!name) throw new ValidationError(`Enter a name for the ${NAMES[list]}.`);
  const taken = items.some((other) => other.id !== id && other.name.toLowerCase() === name.toLowerCase()
    && (list !== 'folders' || other.parentId === parentId));
  if (taken) throw new ValidationError(`There is already a ${NAMES[list]} called “${name}” here.`);

  if (!item) {
    item = { id: randomUUID() };
    if (list === 'categories') item.colour = items.length % COLOURS.length;
    items.push(item);
  }
  item.name = name;
  if (list === 'folders') item.parentId = parentId;
  else if (Number.isInteger(input?.colour) && input.colour >= 0 && input.colour < COLOURS.length) item.colour = input.colour;
}

/** The categories and folders that organise people. */
export function createOrganiser({ contacts, setup }) {
  const read = async (ownerId) => publicSetup(await setup.get(ownerId, ownerId));

  /** Changes the one record that holds a user's categories and folders. */
  const changeSetup = async (ownerId, work) => {
    const apply = (current) => {
      const next = structuredClone(publicSetup(current));
      work(next);
      return { ...current, ...next };
    };
    let record = await setup.update(ownerId, ownerId, apply);
    if (!record) {
      try {
        record = await setup.create(apply({ id: ownerId, ownerId }));
      } catch (error) {
        // Another request created it first.
        if (error.code !== 409) throw error;
        record = await setup.update(ownerId, ownerId, apply);
      }
    }
    return publicSetup(record);
  };

  const kind = (name) => {
    if (!Object.hasOwn(LIMITS, name)) throw new NotFoundError('Not found.');
    return name;
  };

  /** Changes every person who matches. */
  const refile = async (ownerId, matches, changes) => {
    const found = (await contacts.list(ownerId)).filter(matches);
    for (let i = 0; i < found.length; i += 8) {
      await Promise.all(found.slice(i, i + 8).map((person) => contacts.update(ownerId, person.id,
        (current) => ({ ...current, ...changes, updatedAt: new Date().toISOString() }))));
    }
  };

  return {
    setup: read,

    /** A category or folder that is newly chosen must exist. */
    async check(ownerId, fields, current) {
      const chosen = [['categoryId', 'categories'], ['folderId', 'folders']]
        .filter(([field]) => fields[field] && fields[field] !== current?.[field]);
      if (!chosen.length) return;
      const existing = await read(ownerId);
      for (const [field, list] of chosen) {
        if (!existing[list].some((item) => item.id === fields[field])) {
          throw new ValidationError(`That ${NAMES[list]} no longer exists.`);
        }
      }
    },

    /** Says which contact the user is. Blank clears it. */
    async setMe(ownerId, contactId) {
      if (contactId) {
        const person = typeof contactId === 'string' && (await contacts.get(ownerId, contactId));
        if (!person || person.trashedAt) throw new NotFoundError('That person no longer exists.');
      }
      return changeSetup(ownerId, (next) => { next.me = contactId || null; });
    },

    add: (ownerId, name, input) => changeSetup(ownerId, (next) => edit(next, kind(name), null, input)),
    change: (ownerId, name, id, input) => changeSetup(ownerId, (next) => edit(next, kind(name), id, input)),

    /** Keeps the people. Those in a deleted folder move up to the folder above, as do its folders. */
    async drop(ownerId, name, id) {
      let gone;
      const result = await changeSetup(ownerId, (next) => {
        gone = next[kind(name)].find((i) => i.id === id);
        if (!gone) throw new NotFoundError('Not found.');
        remember(id, gone.name);
        next[name] = next[name].filter((i) => i.id !== id);
        if (name === 'folders') {
          for (const folder of next.folders) if (folder.parentId === id) folder.parentId = gone.parentId;
        }
      });
      if (name === 'categories') await refile(ownerId, (p) => p.categoryId === id, { categoryId: null });
      else await refile(ownerId, (p) => p.folderId === id, { folderId: gone.parentId });
      return result;
    },
  };
}
