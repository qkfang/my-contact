// The relationships tab: who someone is linked to, a map around them, and suggestions.
import {
  RELATION_TYPES, connections, describePath, graphOf, relationLabel, suggestions,
} from './relations.js';
import { $, api, attempt, avatar, byId, h, hueOf, initials, photoUrl, state, svg, toast } from './ui.js';

let current = null;
let actions = null;

const relate = attempt(async (to, type) => {
  await actions.saved(await api(`/contacts/${current.id}/relations`, { method: 'POST', body: { to, type } }));
});

const open = (id) => attempt(() => actions.open(id, 'links'));

const chip = (person, detail, extra) => h('li', {},
  h('button', { type: 'button', class: 'who-chip', onclick: open(person.id) },
    avatar(person), h('span', { class: 'lines' }, h('strong', {}, person.name), h('small', {}, detail))),
  extra);

/** The person in the middle, their links around them, and those people's links further out. */
function map(person, graph) {
  const around = connections(graph, person.id, 2);
  const inner = around.filter((c) => c.depth === 1).slice(0, 14);
  if (!inner.length) return null;
  const placed = new Map([[person.id, { x: 0, y: 0 }]]);
  const at = (angle, radius) => ({ x: Math.cos(angle) * radius * 1.35, y: Math.sin(angle) * radius });
  const step = (2 * Math.PI) / inner.length;
  // Starting from the right uses the width of the map when there are only a few.
  inner.forEach((c, i) => placed.set(c.id, { ...at(i * step, 130), angle: i * step }));

  const outer = around.filter((c) => c.depth === 2 && placed.has(c.path[0].id));
  const byParent = Map.groupBy(outer, (c) => c.path[0].id);
  let shown = 0;
  for (const [parent, children] of byParent) {
    const spread = Math.min(step, Math.PI / 2);
    children.slice(0, 4).forEach((c, i, list) => {
      if (shown++ >= 24) return;
      const angle = placed.get(parent).angle + ((i + 0.5) / list.length - 0.5) * spread;
      placed.set(c.id, at(angle, 245));
    });
  }

  const lines = [];
  const labels = [];
  for (const c of around) {
    const to = placed.get(c.id);
    const fromId = c.depth === 1 ? person.id : c.path[0].id;
    const from = placed.get(fromId);
    if (!to || !from) continue;
    lines.push(svg('line', { x1: from.x, y1: from.y, x2: to.x, y2: to.y, class: c.depth === 1 ? 'edge' : 'edge far' }));
    if (c.depth === 1) {
      labels.push(svg('text', { x: to.x * 0.55, y: to.y * 0.55, class: 'edge-label' }, relationLabel(c.path[0].type)));
    }
  }

  const nodes = [...placed].map(([id, { x, y }]) => {
    const p = byId(id);
    const radius = id === person.id ? 28 : inner.some((c) => c.id === id) ? 22 : 15;
    const clip = `clip-${id}`;
    const node = svg('g', {
      transform: `translate(${x} ${y})`, class: 'node', tabindex: 0, role: 'button', 'aria-label': p.name,
      onclick: open(id),
      onkeydown: (event) => { if (event.key === 'Enter') open(id)(); },
    },
    svg('circle', { r: radius, class: `hue-${hueOf(p.name)}` }),
    p.photoVersion
      ? [
        svg('clipPath', { id: clip }, svg('circle', { r: radius })),
        svg('image', {
          href: photoUrl(p), x: -radius, y: -radius, width: radius * 2, height: radius * 2,
          preserveAspectRatio: 'xMidYMid slice', 'clip-path': `url(#${clip})`,
        }),
      ]
      : svg('text', { class: 'initials' }, initials(p.name)),
    svg('text', { y: radius + 14, class: 'name' }, p.name.length > 18 ? `${p.name.slice(0, 17)}…` : p.name));
    return node;
  });

  return svg('svg', { viewBox: '-400 -285 800 590', class: 'map', 'aria-label': `Map of ${person.name}'s connections` },
    lines, labels, nodes);
}

export function renderLinks(person, handlers) {
  current = person;
  actions = handlers;
  const holder = $('#links');
  if (!person) return holder.replaceChildren();

  const graph = graphOf(state.contacts);
  const direct = (graph.get(person.id) ?? []).map((edge) => ({ ...edge, person: byId(edge.id) }))
    .sort((a, b) => a.person.name.localeCompare(b.person.name));
  const further = connections(graph, person.id, 3).filter((c) => c.depth > 1);
  const suggested = suggestions(state.contacts, person.id, graph);

  const directList = direct.length
    ? h('ul', { class: 'related' }, direct.map((edge) => chip(edge.person, relationLabel(edge.type), h('button', {
      type: 'button', class: 'icon', 'aria-label': `Remove link to ${edge.person.name}`,
      onclick: attempt(async () => {
        await actions.saved(await api(`/contacts/${person.id}/relations/${edge.id}`, { method: 'DELETE' }));
      }),
    }, '✕'))))
    : h('p', { class: 'empty' }, 'No relationships yet. Add family, friends or colleagues below.');

  holder.replaceChildren(
    ...[
      directList,
      map(person, graph),
      suggested.length ? h('section', {},
        h('h3', {}, 'Might be connected'),
        h('ul', { class: 'related' }, suggested.map((s) => chip(byId(s.id), s.reason, h('button', {
          type: 'button', onclick: () => relate(s.id, s.type),
        }, `Add ${relationLabel(s.type).toLowerCase()}`))))) : null,
      further.length ? h('section', {},
        h('h3', {}, 'Connected through others'),
        h('ul', { class: 'related' }, further.slice(0, 30).map((c) => {
          const path = `Their ${describePath(c.path)}`;
          return chip(byId(c.id), `${path} (via ${byId(c.path[0].id).name})`);
        }))) : null,
    ].filter(Boolean),
  );
}

const form = $('#relate');
form.elements.type.replaceChildren(...Object.entries(RELATION_TYPES).map(([value, { label }]) => h('option', { value }, label)));
form.addEventListener('submit', attempt(async (event) => {
  event.preventDefault();
  const name = form.elements.person.value.trim().toLowerCase();
  const matches = state.contacts.filter((c) => c.id !== current.id && c.name.toLowerCase() === name);
  let other = matches[0];
  if (matches.length > 1) toast(`${matches.length} people have that name. Linking the first.`);
  if (!other) {
    if (!name || !confirm(`Add “${form.elements.person.value.trim()}” as a new person?`)) return;
    other = await api('/contacts', { method: 'POST', body: { name: form.elements.person.value.trim() } });
    const { interactions, files, ...summary } = other;
    state.contacts.push(summary);
  }
  await relate(other.id, form.elements.type.value);
  form.elements.person.value = '';
}));
