// The dialog that reads a backup of texts or calls and saves what is chosen from it.
import { latestThreads, takeMessages } from './backup.js';
import { conversationKey } from './messaging.js';
import {
  $, api, attempt, changed, formatIso,
} from './ui.js';

const dialog = $('#import-messages');
const file = $('#backup-file');
const scope = $('#backup-scope');
const summary = $('#backup-summary');
const button = $('#backup-import');
// A request has to fit what the server accepts.
const MAX_MESSAGES = 500;
const MAX_BYTES = 700 * 1024;

let all = [];
let chosen = [];
let done = () => {};

export function openImport() {
  all = [];
  file.value = '';
  button.disabled = true;
  summary.textContent = '';
  dialog.showModal();
}

/** Called after an import, so that what is on screen is read again. */
export const onImported = (listener) => { done = listener; };

async function read(source) {
  const reader = source.stream().pipeThrough(new TextDecoderStream()).getReader();
  const found = [];
  let buffer = '';
  for (;;) {
    const { value, done: ended } = await reader.read();
    if (ended) return found;
    const { messages, rest } = takeMessages(buffer + value);
    for (const message of messages) found.push(message);
    buffer = rest;
  }
}

function describe() {
  chosen = scope.value ? latestThreads(all, Number(scope.value)) : all;
  button.disabled = !chosen.length;
  if (!chosen.length) {
    summary.textContent = 'No texts or calls to import were found.';
    return;
  }
  const times = chosen.map((m) => m.at).sort((a, b) => a - b);
  const day = (at) => formatIso(new Date(at).toISOString().slice(0, 10));
  const threads = new Set(chosen.map((m) => conversationKey(m.parties))).size;
  summary.textContent = `${chosen.length} texts and calls in ${threads} conversations, ${day(times[0])} to ${day(times.at(-1))}.`;
}

function* batches(messages) {
  const encoder = new TextEncoder();
  let batch = [];
  let bytes = 0;
  for (const message of messages) {
    const size = encoder.encode(JSON.stringify(message)).length;
    if (batch.length && (batch.length === MAX_MESSAGES || bytes + size > MAX_BYTES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(message);
    bytes += size;
  }
  if (batch.length) yield batch;
}

file.addEventListener('change', attempt(async () => {
  const [source] = file.files;
  if (!source) return;
  button.disabled = true;
  summary.textContent = 'Reading…';
  all = await read(source);
  describe();
}));
scope.addEventListener('change', () => { if (all.length) describe(); });

button.addEventListener('click', attempt(async () => {
  button.disabled = true;
  // Keeps each conversation together, so that it is updated as few times as possible.
  const sorted = chosen.map((message) => [conversationKey(message.parties), message])
    .sort(([a], [b]) => a.localeCompare(b)).map(([, message]) => message);
  const totals = { added: 0, skipped: 0 };
  let sent = 0;
  try {
    for (const messages of batches(sorted)) {
      const result = await api('/conversations/import', { method: 'POST', body: { messages } });
      totals.added += result.added;
      totals.skipped += result.skipped;
      sent += messages.length;
      summary.textContent = `Importing… ${sent} of ${sorted.length}`;
    }
    summary.textContent = `Imported ${totals.added}. ${totals.skipped} were already saved.`;
  } catch (error) {
    // Choosing Import again carries on, as what is saved is skipped.
    button.disabled = false;
    throw error;
  } finally {
    done();
    changed();
  }
}));
