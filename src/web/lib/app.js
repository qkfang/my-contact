import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import multer from 'multer';
import { asActor, createAudit } from './audit.js';
import { authentication } from './auth.js';
import { createBackups } from './backups.js';
import { ValidationError, details, summary } from './contacts.js';
import { toCsv, toVcard } from './export.js';
import { ImageError } from './faces/engine.js';
import { mcpEndpoint } from './mcp/endpoint.js';
import { createMessaging } from './messages.js';
import { createOrganiser } from './organiser.js';
import { HttpError, createService } from './service.js';
import { createTokens } from './tokens.js';

const MB = 1024 * 1024;
export const MAX_FILE_SIZE = 25 * MB;

const today = () => new Date().toISOString().slice(0, 10);

export function createApp({
  contacts: store, tokens: tokenStore, files, setup, messages, audit: auditStore, users, faces,
  env = process.env, log = console,
}) {
  const app = express();
  const auth = authentication(env);
  const audit = createAudit({ contacts: store, store: auditStore, setup, log });
  const { contacts } = audit;
  const organiser = createOrganiser({ contacts, setup });
  const service = createService({ contacts, files, faces, organiser, audit, log });
  const messaging = createMessaging({ store: messages, people: service.list, organiser });
  const backups = createBackups({ contacts, setup, messages, audit: auditStore, files });
  // Never in Azure, where anyone can reach /mcp.
  const tokens = createTokens(tokenStore, env.WEBSITE_SITE_NAME ? undefined : {
    token: env.MYCT_LOCAL_MCP_TOKEN,
    ownerId: env.LOCAL_USER_ID || 'local',
  });
  const upload = (limits) => multer({
    storage: multer.memoryStorage(),
    limits: { fields: 8, ...limits },
    defParamCharset: 'utf8',
  });
  const tracked = (request, response, next) =>
    asActor({ by: request.user.name || request.user.id, source: 'web' }, next);
  // Reading an upload loses track of who sent it, so that is noted again afterwards.
  const attachments = [upload({ fileSize: MAX_FILE_SIZE, files: 10 }).array('files'), tracked];
  const photoUpload = [upload({ fileSize: 10 * MB, files: 1 }).single('photo'), tracked];
  const importUpload = [upload({ fileSize: MAX_FILE_SIZE, files: 1 }).single('file'), tracked];

  const send = async (response, key, headers) => {
    const blob = await service.openBlob(key);
    response.set({ ...headers, 'Content-Length': blob.length });
    await pipeline(blob.stream, response);
  };
  const asUpload = (file) => ({ name: file.originalname, contentType: file.mimetype, buffer: file.buffer });

  app.disable('x-powered-by');
  app.use((request, response, next) => {
    response.set({
      // blob: shows a chosen photo before it is uploaded.
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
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
        await Promise.all([contacts, tokenStore, files, setup, messages, auditStore].map((s) => s.ping()));
      } catch (error) {
        log.error('Health check failed.', error);
        ok = false;
      }
      health = { time: Date.now(), ok };
    }
    response.status(health.ok ? 200 : 503).send(health.ok ? 'Healthy' : 'Unhealthy');
  });

  // Agents use an access token instead of signing in.
  app.all('/mcp', mcpEndpoint({ service, messaging, tokens, log }));

  app.use(auth.middleware);
  // Another site cannot send this header without a CORS preflight, which is never granted.
  app.use((request, response, next) => {
    if (!['GET', 'HEAD'].includes(request.method) && request.get('x-requested-with') !== 'my-contact') {
      return response.status(403).json({ error: 'The request was not sent by this app.' });
    }
    next();
  });
  const pages = path.join(import.meta.dirname, '..', 'public');
  app.use(express.static(pages));
  // Each tab has its own address. The script shows what it names.
  app.get(['/people', '/interactions', '/duplicates', '/settings', '/admin'], (request, response) => {
    response.sendFile('index.html', { root: pages });
  });

  const api = express.Router();
  app.use('/api', api);
  api.use(async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    // The first request from someone new registers them, and gives them their own containers.
    await users?.register(request.user.id);
    next();
  });
  api.use(express.json({ limit: '1mb' }));
  api.use(tracked);

  const person = (response, record, status = 200) => response.status(status).json(details(record));

  api.get('/me', async (request, response) => {
    response.json({
      name: request.user.name,
      local: request.user.local,
      faces: Boolean(faces && (await faces.available())),
      mcpUrl: `${request.user.local ? 'http' : 'https'}://${request.get('host')}/mcp`,
    });
  });

  api.get('/contacts', async (request, response) => {
    response.json((await service.list(request.user.id)).map(summary));
  });
  api.get('/trash', async (request, response) => {
    response.json((await service.trash(request.user.id)).map(summary));
  });
  api.post('/contacts', async (request, response) => {
    person(response, await service.create(request.user.id, request.body), 201);
  });
  api.post('/contacts/bulk', async (request, response) => {
    const { action, ids, value } = request.body ?? {};
    response.json(await service.bulk(request.user.id, String(action), ids, value));
  });
  api.post('/contacts/merge', async (request, response) => {
    const { ids, fields, versions } = request.body ?? {};
    person(response, await service.merge(request.user.id, ids, { fields, versions }));
  });
  api.post('/contacts/merge/preview', async (request, response) => {
    response.json(summary(await service.previewMerge(request.user.id, request.body?.ids)));
  });
  api.get('/contacts/:id', async (request, response) => {
    person(response, await service.get(request.user.id, request.params.id));
  });
  api.get('/contacts/:id/log', async (request, response) => {
    response.json(await service.history(request.user.id, request.params.id));
  });
  api.put('/contacts/:id', async (request, response) => {
    person(response, await service.update(request.user.id, request.params.id, request.body));
  });
  api.patch('/contacts/:id', async (request, response) => {
    person(response, await service.patch(request.user.id, request.params.id, request.body));
  });
  api.delete('/contacts/:id', async (request, response) => {
    await service.remove(request.user.id, request.params.id);
    response.status(204).end();
  });

  api.get('/setup', async (request, response) => {
    response.json(await organiser.setup(request.user.id));
  });
  api.post('/setup/:list', async (request, response) => {
    response.status(201).json(await organiser.add(request.user.id, request.params.list, request.body));
  });
  api.patch('/setup/:list/:id', async (request, response) => {
    const { list, id } = request.params;
    response.json(await organiser.change(request.user.id, list, id, request.body));
  });
  api.delete('/setup/:list/:id', async (request, response) => {
    response.json(await organiser.drop(request.user.id, request.params.list, request.params.id));
  });

  api.put('/profile', async (request, response) => {
    response.json(await messaging.setProfile(request.user.id, request.body?.contactId));
  });
  api.get('/conversations', async (request, response) => {
    response.json(await messaging.list(request.user.id));
  });
  api.post('/conversations/import', async (request, response) => {
    response.json(await messaging.import(request.user.id, request.body?.messages));
  });
  api.get('/timeline', async (request, response) => {
    const { who, channel, before } = request.query;
    response.json(await messaging.timeline(request.user.id, String(who ?? ''), {
      channel: String(channel ?? ''), before: String(before ?? ''),
    }));
  });
  api.put('/conversations/:id/link', async (request, response) => {
    const { key, contactId } = request.body ?? {};
    response.json(await messaging.link(request.user.id, request.params.id, key, contactId));
  });
  api.delete('/conversations/:id', async (request, response) => {
    await messaging.remove(request.user.id, request.params.id);
    response.status(204).end();
  });

  api.post('/contacts/:id/interactions', async (request, response) => {
    person(response, await service.addInteraction(request.user.id, request.params.id, request.body ?? {}), 201);
  });
  api.delete('/contacts/:id/interactions/:entryId', async (request, response) => {
    person(response, await service.removeInteraction(request.user.id, request.params.id, request.params.entryId));
  });

  api.post('/contacts/:id/relations', async (request, response) => {
    const { to, type } = request.body ?? {};
    person(response, await service.relate(request.user.id, request.params.id, to, type));
  });
  api.delete('/contacts/:id/relations/:relatedId', async (request, response) => {
    person(response, await service.unrelate(request.user.id, request.params.id, request.params.relatedId));
  });

  api.post('/contacts/:id/files', attachments, async (request, response) => {
    const uploads = (request.files ?? []).map(asUpload);
    person(response, await service.addFiles(request.user.id, request.params.id, uploads), 201);
  });
  api.get('/contacts/:id/files/:fileId', async (request, response) => {
    const file = await service.getFile(request.user.id, request.params.id, request.params.fileId);
    // Always a download, so an uploaded page or script never runs as part of this site.
    response.attachment(file.name);
    await send(response, file.blob, { 'Content-Type': 'application/octet-stream' });
  });
  api.delete('/contacts/:id/files/:fileId', async (request, response) => {
    person(response, await service.removeFile(request.user.id, request.params.id, request.params.fileId));
  });

  api.put('/contacts/:id/photo', photoUpload, async (request, response) => {
    const { record, face } = await service.setPhoto(request.user.id, request.params.id, request.file?.buffer);
    response.json({ ...details(record), face });
  });
  api.get('/contacts/:id/photo', async (request, response) => {
    // The Trash view shows photos too.
    const { photo } = await service.get(request.user.id, request.params.id, { trashed: true });
    if (!photo) throw new HttpError(404, 'Not found.');
    // The page asks for a new address when the picture changes.
    await send(response, photo.blob, { 'Content-Type': photo.contentType, 'Cache-Control': 'private, max-age=31536000' });
  });
  api.delete('/contacts/:id/photo', async (request, response) => {
    person(response, await service.removePhoto(request.user.id, request.params.id));
  });

  api.post('/faces/identify', photoUpload, async (request, response) => {
    response.json(await service.identify(request.user.id, request.file?.buffer));
  });
  api.post('/contacts/:id/faces', photoUpload, async (request, response) => {
    const index = request.body?.index === undefined ? undefined : Number(request.body.index);
    person(response, await service.learnFace(request.user.id, request.params.id, request.file?.buffer, index), 201);
  });
  api.delete('/contacts/:id/faces', async (request, response) => {
    person(response, await service.forgetFaces(request.user.id, request.params.id));
  });
  api.post('/moments', photoUpload, async (request, response) => {
    const { ids = '', date = today(), note = '' } = request.body ?? {};
    const upload = request.file && asUpload(request.file);
    response.status(201).json({
      saved: await service.saveMoment(request.user.id, ids.split(',').filter(Boolean), upload, { date, note }),
    });
  });

  api.post('/import/preview', importUpload, async (request, response) => {
    const { contacts: found, duplicates, unreadable, columns, ignored } = await service.previewImport(
      request.user.id, request.file?.buffer, request.body?.mode || undefined,
    );
    response.json({
      total: found.length,
      duplicates: duplicates.filter(Boolean).length,
      relations: found.reduce((sum, c) => sum + c.related.length, 0),
      unreadable,
      columns,
      ignored,
      contacts: found.slice(0, 200).map((c, i) => ({
        name: c.name,
        email: c.emails[0]?.value ?? '',
        phone: c.phones[0]?.value ?? '',
        groups: c.groups,
        related: c.related,
        duplicateOf: duplicates[i],
      })),
    });
  });
  api.post('/import', importUpload, async (request, response) => {
    response.json(await service.import(request.user.id, request.file?.buffer, request.body?.mode || undefined));
  });

  for (const [extension, type, format] of [
    ['csv', 'text/csv; charset=utf-8', toCsv],
    ['vcf', 'text/vcard; charset=utf-8', toVcard],
  ]) {
    api.get(`/export.${extension}`, async (request, response) => {
      const all = (await service.list(request.user.id)).sort((a, b) => a.name.localeCompare(b.name));
      response.attachment(`contacts-${today()}.${extension}`);
      response.set('Content-Type', type).send(format(all));
    });
  }

  api.get('/backups', async (request, response) => {
    response.json(await backups.list(request.user.id));
  });
  api.post('/backups', async (request, response) => {
    response.status(201).json(await backups.create(request.user.id));
  });
  api.get('/backups/:id', async (request, response) => {
    const backup = await backups.open(request.user.id, request.params.id);
    response.attachment(backup.name);
    response.set({ 'Content-Type': 'application/zip', 'Content-Length': backup.length });
    await pipeline(backup.stream, response);
  });
  api.delete('/backups/:id', async (request, response) => {
    await backups.remove(request.user.id, request.params.id);
    response.status(204).end();
  });

  api.get('/tokens', async (request, response) => {
    response.json(await tokens.list(request.user.id));
  });
  api.post('/tokens', async (request, response) => {
    response.status(201).json(await tokens.create(request.user.id, request.body));
  });
  api.delete('/tokens/:id', async (request, response) => {
    if (!(await tokens.revoke(request.user.id, request.params.id))) throw new HttpError(404, 'Not found.');
    response.status(204).end();
  });

  api.use(() => {
    throw new HttpError(404, 'Not found.');
  });

  app.use((error, request, response, next) => {
    if (response.headersSent) return response.destroy();
    if (error instanceof multer.MulterError) {
      const tooBig = error.code === 'LIMIT_FILE_SIZE';
      return response.status(tooBig ? 413 : 400).json({ error: tooBig ? 'The file is too large.' : error.message });
    }
    const status = error.status ?? error.statusCode;
    // Errors from the Azure SDKs carry a status too, but their messages are not for the browser.
    const expected = [HttpError, ValidationError, ImageError].some((type) => error instanceof type) || error.expose;
    if (expected) return response.status(status).json({ error: error.message });
    log.error(error);
    response.status(500).json({ error: 'Something went wrong.' });
  });

  return app;
}
