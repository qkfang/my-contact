// How people are filed, found and sorted. The server and the page both use it.

export const COLOURS = ['Blue', 'Purple', 'Orange', 'Teal', 'Slate', 'Green', 'Red', 'Gold'];
/** Stands for "no folder" or "no category" in the address of a view. */
export const NONE = 'none';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const byName = (a, b) => collator.compare(a.name, b.name);

/** Folders in display order, each with its depth. */
export function folderNodes(folders) {
  const nodes = [];
  const add = (parentId, depth) => {
    for (const folder of folders.filter((f) => f.parentId === parentId).sort(byName)) {
      nodes.push({ folder, depth });
      add(folder.id, depth + 1);
    }
  };
  add(null, 0);
  return nodes;
}

/** The IDs of a folder and everything below it. */
export function descendants(folders, id) {
  const found = new Set([id]);
  for (const current of found) {
    for (const folder of folders) if (folder.parentId === current) found.add(folder.id);
  }
  return found;
}

export const matchesWords = (text, query) => (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  .every((word) => text.includes(word));

/** Sorts by the value shown. Blank values stay at the bottom in both directions. */
export function sortBy(items, value, ascending = true) {
  const rows = items.map((item) => ({ item, value: String(value(item) ?? '') }));
  rows.sort((a, b) => (a.value && b.value
    ? collator.compare(a.value, b.value) * (ascending ? 1 : -1)
    : !a.value - !b.value));
  return rows.map((row) => row.item);
}
