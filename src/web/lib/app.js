import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import multer from 'multer';
import { authentication } from './auth.js';
import {
  MAX_INTERACTIONS, ValidationError, details, isValidDate, mergeFields, normalize, summary,
} from './contacts.js';
import { toCsv, toVcard } from './export.js';
import { parseContacts, planImport } from './import/index.js';

const MB = 1024 * 1024;
export const MAX_FILE_SIZE = 25 * MB;
const MAX_FILES_PER_CONTACT = 100;
const INTERACTION_TYPES = ['call', 'message', 'meeting', 'email', 'gift', 'note'];
const PHOTO_TYPES = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))],
  ['image/gif', (b) => b.subarray(0, 4).toString('latin1') === 'GIF8'],
  ['image/webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const notFound = () => new HttpError(404, 'Not found.');

/** Runs work on a few items at a time, so a large import does not flood the database. */
async function pool(items, work, size = 8) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

const now = () => new Date().toISOString();

function newRecord(ownerId, fields) {
  const time = now();
  return { id: randomUUID(), ownerId, ...fields, interactions: [], files: [], photo: null, createdAt: time, updatedAt: time };
}

function idList(value, min, max) {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new ValidationError('Choose some people.');
  const ids = [...new Set(value)];
  if (ids.length < min || ids.length > max) throw new ValidationError(`Choose ${min} to ${max} people.`);
  return ids;
}

export function createApp({ contacts, files, env = process.env, log = console }) {
  const app = express();
  const auth = authentication(env);
  const upload = (limits) => multer({
    storage: multer.memoryStorage(),
    limits: { fields: 5, ...limits },
    defParamCharset: 'utf8',
  });
  const attachments = upload({ fileSize: MAX_FILE_SIZE, files: 10 }).array('files');
  const photoUpload = upload({ fileSize: 5 * MB, files: 1 }).single('photo');
  const importUpload = upload({ fileSize: MAX_FILE_SIZE, files: 1 }).single('file');

  const removeBlobs = (keys) => pool(keys, (key) =>
    files.remove(key).catch((error) => log.error(`Could not delete the file ${key}.`, error)));
  const blobsOf = (record) => [...(record.files ?? []).map((f) => f.blob), record.photo?.blob].filter(Boolean);

  const find = async (request) => {
    const record = await contacts.get(request.user.id, request.params.id);
    if (!record) throw notFound();
    return record;
  };
  const change = async (ownerId, id, edit) => {
    const record = await contacts.update(ownerId, id, (current) => ({ ...edit(current), updatedAt: now() }));
    if (!record) throw notFound();
    return record;
  };

  const remove = async (ownerId, id) => {
    const record = await contacts.remove(ownerId, id);
    if (record) await removeBlobs(blobsOf(record));
    return Boolean(record);
  };

  const send = async (response, key, headers) => {
    const blob = await files.open(key);
    if (!blob) throw notFound();
    response.set({ ...headers, 'Content-Length': blob.length });
    await pipeline(blob.stream, response);
  };

  app.disable('x-powered-by');
  app.use((request, response, next) => {
    response.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      // Not no-referrer: App Service authentication rejects a POST that does not say where it is from.
      'Referrer-Policy': 'same-origin',
      'Strict-Transport-Security': 'max-age=31536000',
    });
    next();
  });

  // Anyone may call this, so the answer is reused for a while.
  let health = { time: 0, ok: false };
  app.get('/healthz', async (request, response) => {
    if (Date.now() - health.time > 15000) {
      let ok = auth.ready;
      try {
        await Promise.all([contacts.ping(), files.ping()]);
      } catch (error) {
        log.error('Health check failed.', error);
        ok = false;
      }
      health = { time: Date.now(), ok };
    }
    response.status(health.ok ? 200 : 503).send(health.ok ? 'Healthy' : 'Unhealthy');
  });

  app.use(auth.middleware);
  // Another site cannot send this header without a CORS preflight, which is never granted.
  app.use((request, response, next) => {
    if (!['GET', 'HEAD'].includes(request.method) && request.get('x-requested-with') !== 'my-contact') {
      return response.status(403).json({ error: 'The request was not sent by this app.' });
    }
    next();
  });
  app.use(express.static(path.join(import.meta.dirname, '..', 'public')));

  const api = express.Router();
  app.use('/api', api);
  api.use((request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  api.use(express.json({ limit: '1mb' }));

  api.get('/me', (request, response) => {
    response.json({ name: request.user.name, local: request.user.local });
  });

  api.get('/contacts', async (request, response) => {
    response.json((await contacts.list(request.user.id)).map(summary));
  });

  api.post('/contacts', async (request, response) => {
    const record = await contacts.create(newRecord(request.user.id, normalize(request.body)));
    response.status(201).json(details(record));
  });

  api.post('/contacts/bulk', async (request, response) => {
    const { action, value } = request.body ?? {};
    const ids = idList(request.body?.ids, 1, 10000);
    const group = typeof value === 'string' ? value.trim().slice(0, 60) : '';
    const same = (g) => g.toLowerCase() === group.toLowerCase();
    const edits = {
      favorite: (c) => ({ ...c, favorite: true }),
      unfavorite: (c) => ({ ...c, favorite: false }),
      addGroup: (c) => ({ ...c, groups: c.groups.some(same) ? c.groups : [...c.groups, group] }),
      removeGroup: (c) => ({ ...c, groups: c.groups.filter((g) => !same(g)) }),
    };
    if (action !== 'delete' && !Object.hasOwn(edits, action)) throw new ValidationError('Unknown action.');
    if (action?.endsWith('Group') && !group) throw new ValidationError('Enter a group name.');

    let changed = 0;
    await pool(ids, async (id) => {
      const done = action === 'delete'
        ? await remove(request.user.id, id)
        : await contacts.update(request.user.id, id, (c) => ({ ...edits[action](c), updatedAt: now() }));
      if (done) changed++;
    });
    response.json({ changed });
  });

  // The first person keeps their details and gains what the others have.
  api.post('/contacts/merge', async (request, response) => {
    const [keepId, ...otherIds] = idList(request.body?.ids, 2, 20);
    const ownerId = request.user.id;
    const others = [];
    for (const id of otherIds) {
      const other = await contacts.get(ownerId, id);
      if (!other) throw notFound();
      others.push(other);
    }
    let unused = [];
    const merged = await change(ownerId, keepId, (current) => {
      unused = [];
      return others.reduce((target, other) => {
        if (target.photo && other.photo) unused.push(other.photo.blob);
        return {
          ...mergeFields(target, other),
          interactions: [...target.interactions, ...other.interactions].slice(-MAX_INTERACTIONS),
          files: [...target.files, ...other.files],
          photo: target.photo ?? other.photo,
        };
      }, current);
    });
    // Their files now belong to the merged record, so only the records are removed.
    for (const id of otherIds) await contacts.remove(ownerId, id);
    await removeBlobs(unused);
    response.json(details(merged));
  });

  api.get('/contacts/:id', async (request, response) => {
    response.json(details(await find(request)));
  });

  api.put('/contacts/:id', async (request, response) => {
    const fields = normalize(request.body);
    const record = await change(request.user.id, request.params.id, (current) => ({ ...current, ...fields }));
    response.json(details(record));
  });

  api.delete('/contacts/:id', async (request, response) => {
    if (!(await remove(request.user.id, request.params.id))) throw notFound();
    response.status(204).end();
  });

  api.post('/contacts/:id/interactions', async (request, response) => {
    const { date, type, note } = request.body ?? {};
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '');
    if (!match || !isValidDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
      throw new ValidationError('Enter the date.');
    }
    if (!INTERACTION_TYPES.includes(type)) throw new ValidationError('Choose what happened.');
    const entry = { id: randomUUID(), date, type, note: String(note ?? '').trim().slice(0, 2000) };
    const record = await change(request.user.id, request.params.id, (current) => {
      if (current.interactions.length >= MAX_INTERACTIONS) throw new ValidationError('This timeline is full.');
      return { ...current, interactions: [...current.interactions, entry] };
    });
    response.status(201).json(details(record));
  });

  api.delete('/contacts/:id/interactions/:entryId', async (request, response) => {
    const record = await change(request.user.id, request.params.id, (current) => ({
      ...current,
      interactions: current.interactions.filter((i) => i.id !== request.params.entryId),
    }));
    response.json(details(record));
  });

  api.post('/contacts/:id/files', attachments, async (request, response) => {
    if (!request.files?.length) throw new ValidationError('Choose a file.');
    const ownerId = request.user.id;
    const existing = await find(request);
    const full = (record) => record.files.length + request.files.length > MAX_FILES_PER_CONTACT;
    const tooMany = () => new ValidationError(`A person can have ${MAX_FILES_PER_CONTACT} files.`);
    if (full(existing)) throw tooMany();

    const added = request.files.map((file) => {
      const id = randomUUID();
      return {
        entry: {
          id,
          name: file.originalname.slice(0, 255),
          size: file.size,
          contentType: file.mimetype,
          uploadedAt: now(),
          blob: `${ownerId}/${existing.id}/${id}`,
        },
        buffer: file.buffer,
      };
    });
    try {
      for (const { entry, buffer } of added) await files.put(entry.blob, buffer, entry.contentType);
      const record = await change(ownerId, existing.id, (current) => {
        if (full(current)) throw tooMany();
        return { ...current, files: [...current.files, ...added.map((a) => a.entry)] };
      });
      response.status(201).json(details(record));
    } catch (error) {
      await removeBlobs(added.map((a) => a.entry.blob));
      throw error;
    }
  });

  const findFile = async (request) => {
    const file = (await find(request)).files.find((f) => f.id === request.params.fileId);
    if (!file) throw notFound();
    return file;
  };

  api.get('/contacts/:id/files/:fileId', async (request, response) => {
    const file = await findFile(request);
    // Always a download, so an uploaded page or script never runs as part of this site.
    response.attachment(file.name);
    await send(response, file.blob, { 'Content-Type': 'application/octet-stream' });
  });

  api.delete('/contacts/:id/files/:fileId', async (request, response) => {
    const file = await findFile(request);
    const record = await change(request.user.id, request.params.id, (current) => ({
      ...current,
      files: current.files.filter((f) => f.id !== file.id),
    }));
    await removeBlobs([file.blob]);
    response.json(details(record));
  });

  api.put('/contacts/:id/photo', photoUpload, async (request, response) => {
    const buffer = request.file?.buffer;
    const contentType = buffer && PHOTO_TYPES.find(([, matches]) => matches(buffer))?.[0];
    if (!contentType) throw new ValidationError('Choose a JPEG, PNG, GIF or WebP picture.');
    const existing = await find(request);
    const id = randomUUID();
    const photo = { id, contentType, blob: `${request.user.id}/${existing.id}/${id}` };
    await files.put(photo.blob, buffer, contentType);
    let previous;
    try {
      const record = await change(request.user.id, existing.id, (current) => {
        previous = current.photo?.blob;
        return { ...current, photo };
      });
      if (previous) await removeBlobs([previous]);
      response.json(details(record));
    } catch (error) {
      await removeBlobs([photo.blob]);
      throw error;
    }
  });

  api.get('/contacts/:id/photo', async (request, response) => {
    const { photo } = await find(request);
    if (!photo) throw notFound();
    // The page asks for a new address when the picture changes.
    await send(response, photo.blob, { 'Content-Type': photo.contentType, 'Cache-Control': 'private, max-age=31536000' });
  });

  api.delete('/contacts/:id/photo', async (request, response) => {
    let previous;
    const record = await change(request.user.id, request.params.id, (current) => {
      previous = current.photo?.blob;
      return { ...current, photo: null };
    });
    if (previous) await removeBlobs([previous]);
    response.json(details(record));
  });

  const plan = async (request) => {
    if (!request.file) throw new ValidationError('Choose a CSV or vCard file.');
    const mode = request.body.mode || 'skip';
    if (!['skip', 'merge', 'add'].includes(mode)) throw new ValidationError('Unknown import option.');
    const parsed = parseContacts(request.file.buffer);
    const existing = await contacts.list(request.user.id);
    return { ...parsed, ...planImport(existing, parsed.contacts, mode) };
  };

  api.post('/import/preview', importUpload, async (request, response) => {
    const { contacts: found, duplicates, unreadable } = await plan(request);
    response.json({
      total: found.length,
      duplicates: duplicates.filter(Boolean).length,
      unreadable,
      contacts: found.slice(0, 200).map((c, i) => ({
        name: c.name,
        email: c.emails[0]?.value ?? '',
        phone: c.phones[0]?.value ?? '',
        groups: c.groups,
        duplicateOf: duplicates[i],
      })),
    });
  });

  api.post('/import', importUpload, async (request, response) => {
    const { contacts: found, creates, updates, unreadable } = await plan(request);
    const ownerId = request.user.id;
    await pool(creates, (fields) => contacts.create(newRecord(ownerId, fields)));
    let updated = 0;
    await pool([...updates], async ([id, incoming]) => {
      const record = await contacts.update(ownerId, id, (current) => ({
        ...incoming.reduce(mergeFields, current),
        updatedAt: now(),
      }));
      if (record) updated++;
    });
    const merged = [...updates.values()].reduce((sum, list) => sum + list.length, 0);
    response.json({
      created: creates.length,
      updated,
      skipped: found.length - creates.length - merged,
      unreadable,
    });
  });

  for (const [extension, type, format] of [
    ['csv', 'text/csv; charset=utf-8', toCsv],
    ['vcf', 'text/vcard; charset=utf-8', toVcard],
  ]) {
    api.get(`/export.${extension}`, async (request, response) => {
      const all = (await contacts.list(request.user.id)).sort((a, b) => a.name.localeCompare(b.name));
      response.attachment(`contacts-${now().slice(0, 10)}.${extension}`);
      response.set('Content-Type', type).send(format(all));
    });
  }

  api.use(() => {
    throw notFound();
  });

  app.use((error, request, response, next) => {
    if (response.headersSent) return response.destroy();
    if (error instanceof multer.MulterError) {
      const tooBig = error.code === 'LIMIT_FILE_SIZE';
      return response.status(tooBig ? 413 : 400).json({ error: tooBig ? 'The file is too large.' : error.message });
    }
    const status = error.status ?? error.statusCode;
    // Errors from the Azure SDKs carry a status too, but their messages are not for the browser.
    const expected = error instanceof HttpError || error instanceof ValidationError || error.expose;
    if (expected && status < 500) return response.status(status).json({ error: error.message });
    log.error(error);
    response.status(500).json({ error: 'Something went wrong.' });
  });

  return app;
}
