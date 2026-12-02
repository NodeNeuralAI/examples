import { cloudTools, memoryCloud } from './cloud.js';
import { databasesFromEnv, sqlTools } from './sql.js';

// The demo's world: the databases in .env plus a fake cloud with the volume from the video.
// "staging-cache" sounds disposable, but production mounts it; the gateway asks the provider, not the name.
export function demoWorld() {
  const databases = databasesFromEnv();
  const cloud = memoryCloud([
    { id: 'vol_9f2', name: 'staging-cache', env: 'production', mountedBy: ['orders-api (production)'] },
    { id: 'vol_3c7', name: 'scratch', env: 'staging', mountedBy: ['orders-api (staging)'] },
  ]);
  return { databases, cloud, tools: [...sqlTools(databases), ...cloudTools(cloud)] };
}
