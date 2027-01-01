// The log of each person: who changed what, and when, with the old and new values. It wraps the store,
// so that everything that changes a person is logged, whether it comes from the page or an agent.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { withNameParts } from '../public/names.js';
import { relationLabel } from '../public/relations.js';

const MAX_VALUE = 20000;

const FIELDS = {
  name: 'Full name', namePrefix: 'Prefix', firstName: 'First name', middleName: 'Middle name', lastName: 'Last name',
  nameSuffix: 'Suffix', nickname: 'Nickname', birthday: 'Birthday', keepInTouchDays: 'Keep in touch (days)',
  groups: 'Groups', notes: 'Notes', phones: 'Phones', emails: 'Emails', imAddresses: 'Instant messaging',
  addresses: 'Addresses', links: 'Links', relationship: 'Who they are', howWeMet: 'How we met', company: 'Company',
  jobTitle: 'Job title', categoryId: 'Category', folderId: 'Folder', favorite: 'Favorite', archived: 'Archived',
  review: 'Review', relations: 'Relationships', relatedNames: 'Named, not in contacts', interactions: 'Activity',
  files: 'Files', photo: 'Photo', faces: 'Learned faces', trashedAt: 'In Trash',
};
const YES_NO = new Set(['favorite', 'archived', 'review', 'trashedAt']);
// These can grow long, so only the entries that were added or removed are logged.
const ENTRY_KEYS = { relations: (e) => `${e.id}|${e.type}`, interactions: (e) => e.id, files: (e) => e.id };

const actors = new AsyncLocalStorage();

/** Runs work as { by, source }, which the log records against the changes it makes. */
export const asActor = (actor, work) => actors.run({ ...actor, names: new Map() }, work);

/** Keeps the name of something that is being deleted, for the entries about what referred to it. */
export const remember = (id, name) => actors.getStore()?.names.set(id, name);

function asText(field, value) {
  if (YES_NO.has(field)) return value ? 'Yes' : '';
  if (!Array.isArray(value)) return String(value ?? '');
  if (field === 'groups') return value.join(', ');
  return value.map((item) => (typeof item === 'string' ? item
    : `${item.label ? `${item.label}: ` : ''}${item.value}${item.preferred ? ' (preferred)' : ''}`)).join('\n');
}

/** The fields that differ, each as { field, from, to } in words. */
async function changesBetween(before, after, nameOf) {
  const old = before ? withNameParts(before) : {};
  const next = withNameParts(after);
  const changes = [];
  const add = (field, from, to) => changes.push({
    field: FIELDS[field], from: from.slice(0, MAX_VALUE), to: to.slice(0, MAX_VALUE),
  });

  for (const field of Object.keys(FIELDS)) {
    const keyOf = ENTRY_KEYS[field];
    if (keyOf) {
      const describe = async (entries, others) => {
        const kept = new Set(others.map(keyOf));
        const lines = await Promise.all(entries.filter((e) => !kept.has(keyOf(e))).map(async (e) => {
          if (field === 'files') return e.name;
          if (field === 'interactions') return `${e.date} ${e.type}: ${e.note}`;
          return `${relationLabel(e.type)}: ${await nameOf('relations', e.id)}`;
        }));
        return lines.join('\n');
      };
      const from = await describe(old[field] ?? [], next[field] ?? []);
      const to = await describe(next[field] ?? [], old[field] ?? []);
      if (from || to) add(field, from, to);
    } else if (field === 'photo') {
      if (old.photo?.id !== next.photo?.id) add(field, old.photo ? 'Previous photo' : '', next.photo ? 'New photo' : '');
    } else if (field === 'faces') {
      // Only how many there are. Face descriptions never leave the server.
      const ids = (record) => (record.faces ?? []).map((f) => f.id).join();
      if (ids(old) !== ids(next)) add(field, String(old.faces?.length ?? 0), String(next.faces?.length ?? 0));
    } else {
      let from = asText(field, old[field]);
      let to = asText(field, next[field]);
      if (from === to) continue;
      if (field === 'categoryId' || field === 'folderId') {
        from = from && await nameOf(field, from);
        to = to && await nameOf(field, to);
      } else if (YES_NO.has(field)) {
        from ||= 'No';
        to ||= 'No';
      }
      add(field, from, to);
    }
  }
  return changes;
}

/** `contacts` is the store to use in place of the one given, so that changes are logged in `store`. */
export function createAudit({ contacts, store, setup, log = console }) {
  const names = async (ownerId, field, id) => {
    const found = field === 'relations'
      ? await contacts.get(ownerId, id)
      : (await setup.get(ownerId, ownerId))?.[field === 'folderId' ? 'folders' : 'categories']?.find((i) => i.id === id);
    return found?.name ?? actors.getStore()?.names.get(id) ?? '(deleted)';
  };

  const entriesOf = (ownerId, contactId) => store.list(ownerId, { contactId });

  // The change is already saved, so a failure here is not reported as a failure to save.
  const note = async (before, after) => {
    try {
      const { ownerId, id: contactId } = after;
      const changes = await changesBetween(before, after, (field, id) => names(ownerId, field, id));
      if (!changes.length) return;
      const action = !before ? 'created'
        : Boolean(before.trashedAt) === Boolean(after.trashedAt) ? 'updated'
          : after.trashedAt ? 'trashed' : 'restored';
      const { by = 'Unknown', source = '' } = actors.getStore() ?? {};
      await store.create({ id: randomUUID(), ownerId, contactId, at: new Date().toISOString(), by, source, action, changes });
    } catch (error) {
      log.error(`Could not log a change to ${after.id}.`, error);
    }
  };

  return {
    contacts: {
      ...contacts,
      async create(record) {
        const created = await contacts.create(record);
        await note(null, record);
        return created;
      },
      async update(ownerId, id, change) {
        let before;
        const updated = await contacts.update(ownerId, id, (current) => {
          before = structuredClone(current);
          return change(current);
        });
        if (updated) await note(before, updated);
        return updated;
      },
      /** Deleting for good takes the log with it. */
      async remove(ownerId, id) {
        const removed = await contacts.remove(ownerId, id);
        if (!removed) return removed;
        remember(id, removed.name);
        try {
          for (const entry of await entriesOf(ownerId, id)) await store.remove(ownerId, entry.id);
        } catch (error) {
          log.error(`Could not delete the log of ${id}.`, error);
        }
        return removed;
      },
    },

    /** A person's log, the latest first. */
    async history(ownerId, contactId) {
      return (await entriesOf(ownerId, contactId))
        .sort((a, b) => b.at.localeCompare(a.at))
        .map(({ id, at, by, source, action, changes }) => ({ id, at, by, source, action, changes }));
    },
  };
}
