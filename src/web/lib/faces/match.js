export const LIKELY = 0.5;
// SFace's published threshold for two pictures being the same person.
export const SAME_PERSON = 0.363;

const similarity = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);

/**
 * Names the faces in a picture. A person is compared by their closest saved face, and is
 * given to at most one face, the strongest match first.
 */
export function matchFaces(faces, people) {
  const known = people.filter((p) => p.faces?.length);
  const candidates = faces.map((face) => known
    .map((person) => ({
      id: person.id,
      name: person.name,
      similarity: Math.max(...person.faces.map((f) => similarity(face.descriptor, f.descriptor))),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 3)
    .map((c) => ({ ...c, similarity: Math.round(c.similarity * 1000) / 1000 })));

  const best = faces.map(() => null);
  const taken = new Set();
  candidates
    .flatMap((list, face) => list.map((c) => ({ face, ...c })))
    .filter((c) => c.similarity >= SAME_PERSON)
    .sort((a, b) => b.similarity - a.similarity)
    .forEach(({ face, ...match }) => {
      if (best[face] || taken.has(match.id)) return;
      best[face] = { ...match, confidence: match.similarity >= LIKELY ? 'likely' : 'possible' };
      taken.add(match.id);
    });

  return faces.map((face, i) => ({
    index: i,
    box: face.box,
    match: best[i],
    candidates: candidates[i].filter((c) => c.similarity >= SAME_PERSON / 2),
  }));
}
