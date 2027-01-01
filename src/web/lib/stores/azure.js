import { setTimeout as delay } from 'node:timers/promises';
import { CosmosClient } from '@azure/cosmos';
import { BlobServiceClient } from '@azure/storage-blob';
import { createUserDirectory } from '../users.js';

// Everyone's data was kept in these before each user had containers of their own.
const SHARED_BLOB_CONTAINER = 'files';
const SHARED_CONTAINERS = { people: 'peopleContainer', setup: 'setupContainer', tokens: 'tokensContainer' };

/** Records in Cosmos DB and files in Blob Storage, in containers that belong to one user. */
export function azureStores({ credential, cosmosEndpoint, databaseId, databaseResourceId, location, blobEndpoint }) {
  const database = new CosmosClient({ endpoint: cosmosEndpoint, aadCredentials: credential }).database(databaseId);
  const blobService = new BlobServiceClient(blobEndpoint, credential);
  const userRecords = database.container('users');

  const exists = async (name) => {
    try {
      await database.container(name).read();
      return true;
    } catch (error) {
      if (error.code === 404) return false;
      throw error;
    }
  };

  // Creating a container is a management operation, which the Cosmos DB data plane does not offer.
  const createContainer = async (name) => {
    const { token } = await credential.getToken('https://management.azure.com/.default');
    const url = `https://management.azure.com${databaseResourceId}/containers/${name}?api-version=2024-05-15`;
    const response = await fetch(url, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        location,
        properties: { resource: { id: name, partitionKey: { paths: ['/ownerId'], kind: 'Hash', version: 2 } } },
      }),
    });
    if (!response.ok) throw new Error(`Could not create the container ${name}: ${response.status} ${await response.text()}`);
    // Waits for the container itself. Reading the status of the operation needs subscription-wide rights.
    for (let attempt = 1; !(await exists(name)); attempt++) {
      if (attempt === 60) throw new Error(`The container ${name} did not appear.`);
      await delay(2000);
    }
  };

  // The originals are left where they are. A new deployment has none.
  const copyShared = async (space) => {
    for (const [shared, own] of Object.entries(SHARED_CONTAINERS)) {
      if (!(await exists(shared))) continue;
      const { resources } = await database.container(shared).items
        .query('SELECT * FROM c', { partitionKey: space.id })
        .fetchAll();
      for (const record of resources) await database.container(space[own]).items.upsert(record);
    }

    const source = blobService.getContainerClient(SHARED_BLOB_CONTAINER);
    if (!(await source.exists())) return;
    const target = blobService.getContainerClient(space.blobContainer);
    for await (const blob of source.listBlobsFlat({ prefix: `${space.id}/` })) {
      const buffer = await source.getBlobClient(blob.name).downloadToBuffer();
      await target.getBlockBlobClient(blob.name)
        .uploadData(buffer, { blobHTTPHeaders: { blobContentType: blob.properties.contentType } });
    }
  };

  const users = createUserDirectory({
    records: {
      async read(userId) {
        const { resource } = await userRecords.item(userId, 'user').read();
        return resource ?? null;
      },
      async create(record) {
        try {
          await userRecords.items.create(record);
          return true;
        } catch (error) {
          if (error.code === 409) return false;
          throw error;
        }
      },
      async replace(record) {
        await userRecords.item(record.id, record.partition).replace(record);
      },
    },
    async setUp(space) {
      // One at a time, as Cosmos DB can refuse changes that overlap.
      for (const own of Object.values(SHARED_CONTAINERS)) await createContainer(space[own]);
      await createContainer(space.messagesContainer);
      await createContainer(space.auditContainer);
      await blobService.getContainerClient(space.blobContainer).createIfNotExists();
      await copyShared(space);
    },
    async addContainers(names) {
      for (const name of names) await createContainer(name);
    },
  });

  const ping = async () => {
    await userRecords.read();
  };
  const collectionOf = (key) => collection(async (ownerId) => {
    let space = await users.find(ownerId);
    // Someone already registered, who may only be using an agent, gets a container added since.
    if (space && !space[key]) space = await users.register(ownerId);
    return space && database.container(space[key]);
  }, ping);

  // A blob's name starts with its owner's ID, which says whose container it is in.
  const containerOf = async (key) => {
    const space = await users.find(key.split('/')[0]);
    return space && blobService.getContainerClient(space.blobContainer);
  };

  const files = {
    /** Saves a Buffer, or a stream such as a backup. */
    async put(key, data, contentType) {
      const blobs = await containerOf(key);
      if (!blobs) throw new Error('The user is not registered.');
      const blob = blobs.getBlockBlobClient(key);
      const options = { blobHTTPHeaders: { blobContentType: contentType } };
      // A stream is sent a block at a time, and the blob is only made once the stream has ended.
      if (Buffer.isBuffer(data)) await blob.uploadData(data, options);
      else await blob.uploadStream(data, undefined, undefined, options);
    },
    async open(key) {
      const blobs = await containerOf(key);
      if (!blobs) return null;
      try {
        const response = await blobs.getBlobClient(key).download();
        return { stream: response.readableStreamBody, length: response.contentLength };
      } catch (error) {
        if (error.statusCode === 404) return null;
        throw error;
      }
    },
    async remove(key) {
      await (await containerOf(key))?.getBlobClient(key).deleteIfExists({ deleteSnapshots: 'include' });
    },
    /** The keys that start with `prefix`, and their sizes. */
    async list(prefix) {
      const blobs = await containerOf(prefix);
      const found = [];
      if (!blobs) return found;
      for await (const blob of blobs.listBlobsFlat({ prefix })) found.push({ key: blob.name, size: blob.properties.contentLength });
      return found;
    },
    async ping() {
      await blobService.listContainers().byPage({ maxPageSize: 1 }).next();
    },
  };

  return {
    users,
    contacts: collectionOf('peopleContainer'),
    tokens: collectionOf('tokensContainer'),
    setup: collectionOf('setupContainer'),
    messages: collectionOf('messagesContainer'),
    audit: collectionOf('auditContainer'),
    files,
  };
}

/** `containerFor` gives the owner's container, or null when they have not registered. */
function collection(containerFor, ping) {
  const store = {
    /** All of the owner's records, or those whose fields equal the ones in `where`. */
    async list(ownerId, where = {}) {
      const container = await containerFor(ownerId);
      if (!container) return [];
      const fields = Object.entries(where);
      const filter = fields.map(([field], i) => `c.${field} = @p${i}`).join(' AND ');
      const { resources } = await container.items
        .query({
          query: `SELECT * FROM c${filter && ` WHERE ${filter}`}`,
          parameters: fields.map(([, value], i) => ({ name: `@p${i}`, value })),
        }, { partitionKey: ownerId })
        .fetchAll();
      return resources;
    },
    /** Creates the record, unless its ID is taken, which says false. */
    async add(record) {
      try {
        await store.create(record);
        return true;
      } catch (error) {
        if (error.code === 409) return false;
        throw error;
      }
    },
    async get(ownerId, id) {
      const container = await containerFor(ownerId);
      if (!container) return null;
      const { resource } = await container.item(id, ownerId).read();
      return resource ?? null;
    },
    async create(record) {
      const container = await containerFor(record.ownerId);
      if (!container) throw new Error('The user is not registered.');
      await container.items.create(record);
      return record;
    },
    async update(ownerId, id, change) {
      // Retries when another request changed the record in between.
      for (let attempt = 1; ; attempt++) {
        const resource = await store.get(ownerId, id);
        if (!resource) return null;
        try {
          const container = await containerFor(ownerId);
          const response = await container.item(id, ownerId).replace(change(structuredClone(resource)), {
            accessCondition: { type: 'IfMatch', condition: resource._etag },
          });
          return response.resource;
        } catch (error) {
          if (error.code !== 412 || attempt === 5) throw error;
        }
      }
    },
    async remove(ownerId, id) {
      const resource = await store.get(ownerId, id);
      if (!resource) return null;
      await (await containerFor(ownerId)).item(id, ownerId).delete();
      return resource;
    },
    ping,
  };
  return store;
}
