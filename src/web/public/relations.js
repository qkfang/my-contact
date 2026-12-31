// How people are related. The server and the browser both use this.
// A relation { id, type } on a person means "that person is their <type>".

export const RELATION_TYPES = {
  spouse: { label: 'Spouse', inverse: 'spouse' },
  partner: { label: 'Partner', inverse: 'partner' },
  parent: { label: 'Parent', inverse: 'child' },
  child: { label: 'Child', inverse: 'parent' },
  sibling: { label: 'Sibling', inverse: 'sibling' },
  grandparent: { label: 'Grandparent', inverse: 'grandchild' },
  grandchild: { label: 'Grandchild', inverse: 'grandparent' },
  auntuncle: { label: 'Aunt or uncle', inverse: 'niecenephew' },
  niecenephew: { label: 'Niece or nephew', inverse: 'auntuncle' },
  cousin: { label: 'Cousin', inverse: 'cousin' },
  relative: { label: 'Relative', inverse: 'relative' },
  friend: { label: 'Friend', inverse: 'friend' },
  neighbour: { label: 'Neighbour', inverse: 'neighbour' },
  colleague: { label: 'Colleague', inverse: 'colleague' },
  manager: { label: 'Manager', inverse: 'report' },
  report: { label: 'Reports to them', inverse: 'manager' },
  classmate: { label: 'Classmate', inverse: 'classmate' },
  other: { label: 'Connected', inverse: 'other' },
};

const SYNONYMS = {
  wife: 'spouse', husband: 'spouse', 'domestic partner': 'partner', girlfriend: 'partner', boyfriend: 'partner',
  mother: 'parent', father: 'parent', mum: 'parent', mom: 'parent', dad: 'parent',
  son: 'child', daughter: 'child', kid: 'child', brother: 'sibling', sister: 'sibling',
  grandmother: 'grandparent', grandfather: 'grandparent', grandson: 'grandchild', granddaughter: 'grandchild',
  aunt: 'auntuncle', uncle: 'auntuncle', 'aunt or uncle': 'auntuncle',
  niece: 'niecenephew', nephew: 'niecenephew', 'niece or nephew': 'niecenephew',
  family: 'relative', neighbor: 'neighbour', coworker: 'colleague', 'co worker': 'colleague',
  boss: 'manager', assistant: 'report', 'direct report': 'report', 'reports to them': 'report',
  schoolmate: 'classmate', connected: 'other',
};

export function relationType(value) {
  const key = String(value ?? '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  if (Object.hasOwn(RELATION_TYPES, key)) return key;
  return SYNONYMS[key] ?? 'other';
}

export const relationLabel = (type) => RELATION_TYPES[type]?.label ?? RELATION_TYPES.other.label;

/** Every connection, in both directions, as a map from a person's ID to [{ id, type }]. */
export function graphOf(people) {
  const graph = new Map(people.map((p) => [p.id, []]));
  const add = (from, to, type) => {
    const edges = graph.get(from);
    // Someone in Trash is not among the people, although links to them are kept.
    if (edges && graph.has(to) && from !== to && !edges.some((e) => e.id === to)) edges.push({ id: to, type });
  };
  for (const person of people) {
    for (const { id, type } of person.relations ?? []) {
      add(person.id, id, type);
      add(id, person.id, RELATION_TYPES[type]?.inverse ?? 'other');
    }
  }
  return graph;
}

/**
 * Everyone within a number of steps, nearest first. The path lists each step, so that
 * "their spouse's sibling" can be told from the start person's point of view.
 */
export function connections(graph, start, maxDepth = 2) {
  const seen = new Set([start]);
  const found = [];
  let frontier = [{ id: start, path: [] }];
  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const next = [];
    for (const { id, path } of frontier) {
      for (const edge of graph.get(id) ?? []) {
        if (seen.has(edge.id)) continue;
        seen.add(edge.id);
        const entry = { id: edge.id, depth, path: [...path, edge] };
        found.push(entry);
        next.push(entry);
      }
    }
    frontier = next;
  }
  return found;
}

export const shortestPath = (graph, from, to) =>
  connections(graph, from, graph.size).find((c) => c.id === to)?.path ?? null;

export const describePath = (path) => path.map((step) => relationLabel(step.type).toLowerCase()).join(' → ');

const clean = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function familyName(name) {
  const cjk = /^[\u3400-\u9fff\uac00-\ud7af]{2,4}$/;
  if (cjk.test(name)) return name[0];
  const words = clean(name).split(' ');
  return words.length > 1 ? words.at(-1) : '';
}

/** People who are probably connected but not linked yet, with the reason. */
export function suggestions(people, id, graph = graphOf(people)) {
  const person = people.find((p) => p.id === id);
  if (!person) return [];
  const linked = new Set([id, ...(graph.get(id) ?? []).map((e) => e.id)]);
  const addresses = new Set((person.addresses ?? []).map((a) => clean(a.value)).filter((a) => a.length > 8));
  const familyOf = (p) => (p.lastName ? clean(p.lastName) : familyName(p.name));
  const family = familyOf(person);
  const company = clean(person.company ?? '');
  const result = [];
  for (const other of people) {
    if (linked.has(other.id)) continue;
    if ((other.addresses ?? []).some((a) => addresses.has(clean(a.value)))) {
      result.push({ id: other.id, reason: 'Same address', type: 'relative', rank: 0 });
    } else if (family && familyOf(other) === family) {
      result.push({ id: other.id, reason: 'Same family name', type: 'relative', rank: 1 });
    } else if (company && clean(other.company ?? '') === company) {
      result.push({ id: other.id, reason: `Both at ${other.company}`, type: 'colleague', rank: 2 });
    }
  }
  return result.sort((a, b) => a.rank - b.rank).slice(0, 8).map(({ rank, ...s }) => s);
}

/* Dates to remember */

export const dayNumber = (year, month, day) => Date.UTC(year, month - 1, day) / 86400000;
export const isoDay = (iso) => dayNumber(...iso.slice(0, 10).split('-').map(Number));

export function nextBirthday(person, today) {
  if (!person.birthday) return null;
  const month = Number(person.birthday.slice(-5, -3));
  const day = Number(person.birthday.slice(-2));
  const born = person.birthday.startsWith('-') ? null : Number(person.birthday.slice(0, 4));
  let year = new Date(today * 86400000).getUTCFullYear();
  if (dayNumber(year, month, day) < today) year++;
  return { date: dayNumber(year, month, day), days: dayNumber(year, month, day) - today, age: born && year - born };
}

/** Days until it is time to get in touch again. Negative means overdue. */
export function dueIn(person, today) {
  if (!person.keepInTouchDays) return null;
  return isoDay(person.lastContactedAt || person.createdAt) + person.keepInTouchDays - today;
}
