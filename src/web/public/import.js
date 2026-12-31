// Bulk set-up: a sheet or vCard of people, then a folder of photos named after them.
import { $, api, attempt, h, load, savePhoto, state, toast } from './ui.js';

const dialog = $('#import');
const form = $('#import-form');
const button = $('[type="submit"]', form);
let previewNumber = 0;

export function openImport() {
  form.reset();
  $('#photo-files').value = '';
  renderMatches([]);
  preview();
  dialog.showModal();
}

const preview = attempt(async () => {
  const number = ++previewNumber;
  button.disabled = true;
  $('#import-preview').replaceChildren();
  $('#import-summary').textContent = '';
  $('#import-columns').textContent = '';
  if (!form.elements.file.files.length) return;
  $('#import-summary').textContent = 'Reading…';
  let result;
  try {
    result = await api('/import/preview', { method: 'POST', body: new FormData(form) });
  } catch (error) {
    if (number === previewNumber) $('#import-summary').textContent = '';
    throw error;
  }
  if (number !== previewNumber) return;

  $('#import-summary').textContent = [
    `${result.total} contacts found.`,
    result.duplicates ? `${result.duplicates} already here or repeated in the file.` : '',
    result.relations ? `${result.relations} relationships to link.` : '',
    result.unreadable ? `${result.unreadable} without a name are left out.` : '',
  ].filter(Boolean).join(' ');
  $('#import-columns').textContent = result.ignored.length ? `Columns left out: ${result.ignored.join(', ')}` : '';
  $('#import-preview').replaceChildren(
    h('thead', {}, h('tr', {}, ['Name', 'Phone', 'Email', 'Groups', 'Related', ''].map((t) => h('th', {}, t)))),
    h('tbody', {}, result.contacts.map((c) => h('tr', { class: c.duplicateOf ? 'duplicate' : '' },
      [
        c.name, c.phone, c.email, c.groups.join(', '), c.related.map((r) => r.name).join(', '),
        c.duplicateOf ? `Matches ${c.duplicateOf}` : '',
      ].map((t) => h('td', {}, t))))));
  button.disabled = !result.total;
});

form.addEventListener('change', preview);
form.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  button.disabled = true;
  $('#import-summary').textContent = 'Importing…';
  try {
    const result = await api('/import', { method: 'POST', body: new FormData(form) });
    form.reset();
    preview();
    await load();
    $('#import-summary').textContent = [
      `Added ${result.created}, updated ${result.updated}, skipped ${result.skipped}.`,
      result.linked ? `Linked ${result.linked} relationships.` : '',
      result.unmatched ? `${result.unmatched} related names are not in your contacts.` : '',
      result.photos ? `Set ${result.photos} photos from the file.` : '',
    ].filter(Boolean).join(' ');
    toast('Imported. You can now add their photos below.');
  } catch (error) {
    await load();
    await preview();
    throw error;
  }
}));

/* Photos named after people */

const key = (text) => text.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}]+/gu, '');
let matches = [];

function match(file) {
  const name = key(file.name.replace(/\.[^.]+$/, ''));
  return state.contacts.find((c) => key(c.name) === name)
    ?? state.contacts.find((c) => c.nickname?.split(/[,，]/).some((nickname) => key(nickname) === name));
}

function renderMatches(list) {
  matches = list;
  const found = list.filter((m) => m.person);
  $('#photo-matches').replaceChildren(...list.map((m) => h('li', {},
    h('span', {}, m.file.name), h('small', {}, m.person ? `→ ${m.person.name}` : 'No one has this name'))));
  $('#set-photos').disabled = !found.length;
  $('#set-photos').textContent = found.length ? `Set ${found.length} photo${found.length === 1 ? '' : 's'}` : 'Set photos';
  $('#photo-summary').textContent = '';
}

$('#photo-files').addEventListener('change', (event) => {
  renderMatches([...event.target.files].map((file) => ({ file, person: match(file) })));
});

$('#set-photos').addEventListener('click', attempt(async () => {
  const chosen = matches.filter((m) => m.person);
  const counts = { saved: 0, learned: 0, failed: [] };
  $('#set-photos').disabled = true;
  for (const [i, { file, person }] of chosen.entries()) {
    $('#photo-summary').textContent = `Uploading ${i + 1} of ${chosen.length}…`;
    try {
      const { face } = await savePhoto(person.id, file);
      counts.saved++;
      if (face === 'learned') counts.learned++;
    } catch {
      counts.failed.push(file.name);
    }
  }
  await load();
  $('#photo-summary').textContent = `${counts.saved} photos saved, ${counts.learned} faces learned.`
    + (counts.failed.length ? ` Could not use: ${counts.failed.join(', ')}.` : '');
}));
