// "Who's in a photo?": names the faces, learns from corrections, and records the moment.
import { openPerson } from './person.js';
import { $, api, attempt, byId, dropTarget, h, isoToday, load, shrink, state, toast } from './ui.js';

const dialog = $('#identify');
const moment = $('#moment');
let photo = null;
let image = null;
let faces = [];
let request = 0;

export function openIdentify() {
  if (!state.me.faces) throw new Error('Face recognition is not set up on this server.');
  reset();
  dialog.showModal();
}

function reset() {
  request++;
  photo = null;
  faces = [];
  $('#stage').replaceChildren();
  $('#found').replaceChildren();
  $('#identify-summary').textContent = '';
  moment.hidden = true;
  moment.reset();
  moment.elements.date.value = isoToday();
}

/** A small picture of one face, cut from the photo. */
function crop(box) {
  const canvas = h('canvas', { width: 72, height: 72, class: 'face-crop' });
  const side = Math.max(box.width * image.width, box.height * image.height) * 1.25;
  const x = (box.x + box.width / 2) * image.width - side / 2;
  const y = (box.y + box.height / 2) * image.height - side / 2;
  canvas.getContext('2d').drawImage(image, x, y, side, side, 0, 0, 72, 72);
  return canvas;
}

async function learn(face, person) {
  const body = new FormData();
  body.append('index', face.index);
  body.append('photo', photo, 'photo.jpg');
  await api(`/contacts/${person.id}/faces`, { method: 'POST', body });
  face.person = person;
  face.note = 'Learned. They will be easier to recognise next time.';
  await load();
  render();
}

const assign = attempt(async (face, typed) => {
  const name = typed.trim();
  if (!name) return;
  let person = state.contacts.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!person) {
    if (!confirm(`Add “${name}” as a new person?`)) return;
    person = await api('/contacts', { method: 'POST', body: { name } });
    await load();
  }
  await learn(face, person);
});

function faceRow(face) {
  const input = h('input', { list: 'person-names', placeholder: face.person ? 'Someone else?' : 'Who is this?', 'aria-label': `Name face ${face.index + 1}` });
  const others = face.candidates.filter((c) => c.id !== face.person?.id && byId(c.id));
  let title = 'Not recognised';
  if (face.person) title = face.person.name;
  let detail = face.note;
  if (!detail && face.match) detail = face.match.confidence === 'likely' ? 'Likely match' : 'Possible match. Please check.';

  return h('li', { 'data-face': face.index },
    h('span', { class: 'face-number' }, String(face.index + 1)),
    crop(face.box),
    h('div', { class: 'lines' },
      face.person
        ? h('button', { type: 'button', class: 'link name', onclick: attempt(() => openPerson(face.person.id)) }, title)
        : h('strong', {}, title),
      h('small', {}, detail ?? ''),
      h('div', { class: 'face-actions' },
        face.match && !face.note
          ? h('button', { type: 'button', onclick: attempt(() => learn(face, byId(face.match.id))) }, 'Yes, that’s them')
          : null,
        !face.person && others.length
          ? others.slice(0, 2).map((c) => h('button', { type: 'button', onclick: attempt(() => learn(face, byId(c.id))) }, `Is it ${c.name}?`))
          : null,
        h('form', {
          onsubmit: (event) => {
            event.preventDefault();
            assign(face, input.value);
          },
        }, input, h('button', { type: 'submit' }, 'Set')))));
}

function render() {
  const boxes = faces.map((face) => {
    const box = h('button', {
      type: 'button', class: `face-box ${face.person ? 'known' : ''}`,
      'aria-label': face.person?.name ?? `Face ${face.index + 1}`,
      onclick: () => $(`[data-face="${face.index}"] input`).focus(),
    }, h('span', {}, `${face.index + 1}. ${face.person?.name ?? '?'}`));
    // Set through the style object, which the content security policy allows.
    Object.assign(box.style, {
      left: `${face.box.x * 100}%`, top: `${face.box.y * 100}%`,
      width: `${face.box.width * 100}%`, height: `${face.box.height * 100}%`,
    });
    return box;
  });
  $('#stage').replaceChildren(h('img', { src: image.src, alt: 'The photo' }), ...boxes);
  $('#found').replaceChildren(...faces.map(faceRow));
  const people = faces.filter((f) => f.person);
  moment.hidden = !people.length;
  $('#moment-people').textContent = people.map((f) => f.person.name).join(', ');
}

const identify = attempt(async ([file]) => {
  if (!file) return;
  reset();
  const number = request;
  $('#identify-summary').textContent = 'Looking for faces…';
  try {
    photo = await shrink(file, 1600);
    const body = new FormData();
    body.append('photo', photo, 'photo.jpg');
    const result = await api('/faces/identify', { method: 'POST', body });
    if (number !== request) return;
    image = new Image();
    image.src = URL.createObjectURL(photo);
    await image.decode();
    faces = result.faces.map((face) => ({ ...face, person: face.match && byId(face.match.id) }));
    const named = faces.filter((f) => f.person).length;
    $('#identify-summary').textContent = faces.length
      ? `${faces.length} face${faces.length === 1 ? '' : 's'} found, ${named} recognised.`
        + (result.known ? '' : ' Nobody can be recognised yet. Give people a photo, or name the faces here.')
      : 'No faces were found.';
    render();
  } catch (error) {
    if (number === request) $('#identify-summary').textContent = '';
    throw error;
  }
});

dropTarget($('#identify-drop'), $('#identify-input'), identify);

moment.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const { date, note, keep } = moment.elements;
  const body = new FormData();
  body.append('ids', [...new Set(faces.filter((f) => f.person).map((f) => f.person.id))].join(','));
  body.append('date', date.value);
  body.append('note', note.value);
  if (keep.checked) body.append('photo', photo, `photo-${date.value}.jpg`);
  const { saved } = await api('/moments', { method: 'POST', body });
  await load();
  moment.hidden = true;
  toast(`Logged for ${saved} ${saved === 1 ? 'person' : 'people'}.`);
}));
