import { createApp } from '../lib/app.js';
import { localStores } from '../lib/stores/local.js';

export async function start(env = {}, faces, users) {
  const stores = await localStores();
  const server = createApp({ ...stores, users, faces, env, log: { error: () => {} } }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const json = body && !(body instanceof FormData);
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { 'x-requested-with': 'my-contact', ...(json && { 'content-type': 'application/json' }), ...headers },
      body: json ? JSON.stringify(body) : body,
    });
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.includes('json');
    return { status: response.status, headers: response.headers, body: isJson ? JSON.parse(text) : text };
  };
  return { call, base, stores, close: () => server.close() };
}

export const form = (field, content, name, extra = {}) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(extra)) body.append(key, value);
  body.append(field, new Blob([content]), name);
  return body;
};

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
