import path from 'node:path';
import { createApp } from './lib/app.js';
import { faceEngine } from './lib/faces/engine.js';
import { localStores } from './lib/stores/local.js';

const env = process.env;
const hosted = Boolean(env.WEBSITE_SITE_NAME);

async function stores() {
  if (!env.AZURE_COSMOS_ENDPOINT) {
    if (hosted) throw new Error('AZURE_COSMOS_ENDPOINT is missing.');
    const folder = path.resolve(env.DATA_FOLDER ?? path.join(import.meta.dirname, '.data'));
    console.log(`Storing data in ${folder}`);
    return localStores(folder);
  }
  const [{ DefaultAzureCredential, ManagedIdentityCredential }, { azureStores }] = await Promise.all([
    import('@azure/identity'),
    import('./lib/stores/azure.js'),
  ]);
  const setting = (name) => {
    if (!env[name]) throw new Error(`${name} is missing.`);
    return env[name];
  };
  return azureStores({
    credential: hosted
      ? new ManagedIdentityCredential({ clientId: setting('AZURE_CLIENT_ID') })
      : new DefaultAzureCredential(),
    cosmosEndpoint: env.AZURE_COSMOS_ENDPOINT,
    databaseId: env.AZURE_COSMOS_DATABASE ?? 'contacts',
    // Needed to create each new user's containers.
    databaseResourceId: setting('AZURE_COSMOS_DATABASE_ID'),
    location: setting('AZURE_LOCATION'),
    blobEndpoint: setting('AZURE_BLOB_ENDPOINT'),
  });
}

const app = createApp({ ...(await stores()), faces: faceEngine() });
const port = Number(env.PORT) || 3000;
// Without sign-in, only this computer may connect.
app.listen(port, hosted ? '0.0.0.0' : '127.0.0.1', (error) => {
  // A port in use arrives here. Ignored, the process would end as if all had gone well.
  if (error) throw error;
  console.log(`My Contact is on http://localhost:${port}`);
});
