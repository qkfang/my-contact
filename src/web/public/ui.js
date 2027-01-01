// Helpers and the list of people that every part of the page shares.
import { byName, folderNodes } from './organise.js';
import { isoDay } from './relations.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function build(element, attributes, children) {
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value !== false && value !== null && value !== undefined) element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/** Builds an element. Text is always added as text, never as HTML. */
export const h = (tag, attributes = {}, ...children) => build(document.createElement(tag), attributes, children);
export const svg = (tag, attributes = {}, ...children) =>
  build(document.createElementNS('http://www.w3.org/2000/svg', tag), attributes, children);

export const icon = (name, attributes = {}) =>
  svg('svg', { 'aria-hidden': 'true', ...attributes }, svg('use', { href: `/icons.svg#${name}` }));

export const state = {
  contacts: [], trash: [], conversations: [], setup: { categories: [], folders: [], me: null }, me: null,
};
const listeners = [];
export const onChange = (listener) => listeners.push(listener);
export const changed = () => listeners.forEach((listener) => listener());
export const byId = (id) => state.contacts.find((c) => c.id === id);

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'x-requested-with': 'my-contact' };
  if (body && !(body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, { method, headers, body, redirect: 'manual' });
  // The sign-in ran out. Loading the page again starts a new one.
  if (response.type === 'opaqueredirect' || response.status === 401) {
    location.reload();
    throw new Error('Signing in again…');
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw Object.assign(new Error(data?.error ?? `The request failed (${response.status}).`), { status: response.status });
  }
  return data;
}

/** The conversations, which say when each person was last in touch. The page works without them. */
export const loadConversations = () => api('/conversations').then(
  (found) => { state.conversations = found; },
  (error) => toast(error.message, true),
);

export async function load() {
  [state.contacts, state.trash] = await Promise.all([api('/contacts'), api('/trash'), loadConversations()]);
  changed();
}

export async function loadSetup() {
  state.setup = await api('/setup');
  changed();
}

export const nameIn = (list, id) => state.setup[list].find((item) => item.id === id)?.name ?? '';

/** The choices for a person's folder or category, after the choice of none. */
export function filingOptions(list, current, none) {
  const offered = list === 'folders'
    ? folderNodes(state.setup.folders)
    : [...state.setup.categories].sort(byName).map((category) => ({ folder: category, depth: 0 }));
  return [h('option', { value: '' }, none),
    ...offered.map(({ folder, depth }) => h('option', { value: folder.id, selected: folder.id === current },
      `${'\u2003'.repeat(depth)}${folder.name}`))];
}

let toastTimer;
export function toast(message, bad = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = bad ? 'bad' : '';
  element.hidden = false;
  // A dialog covers the page, so the message has to be inside the one on top. The person dialog
  // opens over the others.
  ($('#person[open]') ?? $('dialog[open]') ?? document.body).append(element);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 5000);
}

export const attempt = (work) => async (...args) => {
  try {
    await work(...args);
  } catch (error) {
    toast(error.message, true);
  }
};

/* Dates */

export const today = () => {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000;
};
export const isoToday = () => new Date(today() * 86400000).toISOString().slice(0, 10);
export const formatDay = (day, withYear = true) => new Date(day * 86400000).toLocaleDateString(undefined, {
  timeZone: 'UTC', day: 'numeric', month: 'short', ...(withYear && { year: 'numeric' }),
});
export const formatIso = (iso) => formatDay(isoDay(iso));
export const inDays = (days) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

/* People */

export const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
export const hueOf = (name) => [...name].reduce((sum, c) => sum + c.codePointAt(0), 0) % 8;
export const photoUrl = (contact) => `/api/contacts/${contact.id}/photo?v=${contact.photoVersion}`;

export function avatar(contact, extra = '') {
  return h('span', { class: `avatar hue-${hueOf(contact.name)} ${extra}` },
    contact.photoVersion ? h('img', { src: photoUrl(contact), alt: '' }) : initials(contact.name));
}

export const size = (bytes) => (bytes < 1024 ? `${bytes} B`
  : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** Phone photos are large. Shrinking them in the browser also turns them the right way up. */
export async function shrink(file, longest = 512) {
  const image = await createImageBitmap(file).catch(() => { throw new Error(`${file.name || 'That picture'} cannot be read.`); });
  const scale = Math.min(1, longest / Math.max(image.width, image.height));
  const canvas = h('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

export const FACE_MESSAGES = {
  learned: 'Photo saved. This face can now be recognised in other photos.',
  none: 'Photo saved. No face was found in it.',
  several: 'Photo saved. It has several faces, so none was learned. Use “Who’s in a photo?” to pick the right one.',
  small: 'Photo saved. The face is too small to learn from.',
  unavailable: 'Photo saved.',
};

export async function savePhoto(id, file) {
  const body = new FormData();
  body.append('photo', await shrink(file, 1024), 'photo.jpg');
  return api(`/contacts/${id}/photo`, { method: 'PUT', body });
}

/** Lets files be chosen or dropped on an element. */
export function dropTarget(element, input, take) {
  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    await take(files);
  });
  for (const type of ['dragenter', 'dragover']) {
    element.addEventListener(type, (event) => { event.preventDefault(); element.classList.add('over'); });
  }
  element.addEventListener('dragleave', () => element.classList.remove('over'));
  element.addEventListener('drop', (event) => {
    event.preventDefault();
    element.classList.remove('over');
    take([...event.dataTransfer.files]);
  });
}
