import { CosmosClient } from '@azure/cosmos';
import { BlobServiceClient } from '@azure/storage-blob';

/** Contacts in Cosmos DB, partitioned by the signed-in user, and files in Blob Storage. */
export function azureStores({ credential, cosmosEndpoint, databaseId, blobEndpoint, containerName }) {
  const container = new CosmosClient({ endpoint: cosmosEndpoint, aadCredentials: credential })
    .database(databaseId)
    .container('people');
  const blobs = new BlobServiceClient(blobEndpoint, credential).getContainerClient(containerName);

  const item = (ownerId, id) => container.item(id, ownerId);

  const contacts = {
    async list(ownerId) {
      const { resources } = await container.items
        .query('SELECT * FROM c', { partitionKey: ownerId })
        .fetchAll();
      return resources;
    },
    async get(ownerId, id) {
      const { resource } = await item(ownerId, id).read();
      return resource ?? null;
    },
    async create(record) {
      await container.items.create(record);
      return record;
    },
    async update(ownerId, id, change) {
      // Retries when another request changed the record in between.
      for (let attempt = 1; ; attempt++) {
        const resource = await contacts.get(ownerId, id);
        if (!resource) return null;
        try {
          const response = await item(ownerId, id).replace(change(structuredClone(resource)), {
            accessCondition: { type: 'IfMatch', condition: resource._etag },
          });
          return response.resource;
        } catch (error) {
          if (error.code !== 412 || attempt === 5) throw error;
        }
      }
    },
    async remove(ownerId, id) {
      const resource = await contacts.get(ownerId, id);
      if (!resource) return null;
      await item(ownerId, id).delete();
      return resource;
    },
    async ping() {
      await container.read();
    },
  };

  const files = {
    async put(key, buffer, contentType) {
      await blobs.getBlockBlobClient(key).uploadData(buffer, { blobHTTPHeaders: { blobContentType: contentType } });
    },
    async open(key) {
      try {
        const response = await blobs.getBlobClient(key).download();
        return { stream: response.readableStreamBody, length: response.contentLength };
      } catch (error) {
        if (error.statusCode === 404) return null;
        throw error;
      }
    },
    async remove(key) {
      await blobs.getBlobClient(key).deleteIfExists({ deleteSnapshots: 'include' });
    },
    async ping() {
      await blobs.getProperties();
    },
  };

  return { contacts, files };
}
