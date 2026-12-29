import { randomInt } from 'node:crypto';

// Lowercase only, because blob container names allow no capitals.
const CODE_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const newCode = () => Array.from({ length: 6 }, () => CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)]).join('');

function newSpace(userId) {
  const code = newCode();
  return {
    id: userId,
    // All records share one partition, so that Cosmos DB can keep the codes unique.
    partition: 'user',
    code,
    peopleContainer: `${code}-people`,
    setupContainer: `${code}-setup`,
    tokensContainer: `${code}-tokens`,
    blobContainer: `${code}-files`,
    createdAt: new Date().toISOString(),
    // False until the containers exist and hold what the user had before.
    ready: false,
  };
}

/**
 * Who has registered, and where their data is. `records` keeps one record for each user:
 * read(userId), create(record), which says false when the user or the code is already there,
 * and replace(record). `setUp` creates a user's containers and must be safe to repeat.
 */
export function createUserDirectory({ records, setUp }) {
  // A space never changes once it is ready.
  const ready = new Map();
  const pending = new Map();

  // Access tokens name their owner, so an ID can be anything a caller sends.
  const read = async (userId) => (/^[\w-]{1,100}$/.test(userId) ? records.read(userId) : null);

  const provision = async (userId) => {
    // The record is written first, so that a repeat after a failure reuses the same names.
    let space = await read(userId);
    for (let attempt = 1; !space; attempt++) {
      if (attempt > 5) throw new Error('No free user code was found.');
      const fresh = newSpace(userId);
      // When it is not created, either another instance added this user, or the code is taken.
      space = (await records.create(fresh)) ? fresh : await read(userId);
    }
    if (!space.ready) {
      await setUp(space);
      space = { ...space, ready: true };
      await records.replace(space);
    }
    ready.set(userId, space);
    return space;
  };

  return {
    /** The user's space, or null when they have not registered. */
    async find(userId) {
      if (ready.has(userId)) return ready.get(userId);
      const space = await read(userId);
      if (!space?.ready) return null;
      ready.set(userId, space);
      return space;
    },

    /** The user's space, which is created the first time. Only for someone who has signed in. */
    async register(userId) {
      if (ready.has(userId)) return ready.get(userId);
      // The page asks for several things at once, which all wait for the same registration.
      if (!pending.has(userId)) pending.set(userId, provision(userId).finally(() => pending.delete(userId)));
      return pending.get(userId);
    },
  };
}
