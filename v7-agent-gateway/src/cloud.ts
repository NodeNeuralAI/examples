import type { Credential, Env, Tool } from './types.js';

// The slice of a cloud provider's API the agent can reach through the gateway. Railway, AWS, Fly…
// each have their own; adapt this interface. The point: the environment of a volume comes from the
// provider (where it is mounted), not from the volume's name or the agent's guess.
export type Volume = { id: string; name: string; env: Env; mountedBy: string[] };

export type CloudApi = {
  getVolume: (id: string) => Promise<Volume | undefined>;
  deleteVolume: (id: string, credential: Credential) => Promise<void>;
};

const str = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value;
};

export function cloudTools(cloud: CloudApi): Tool[] {
  const volume = async (args: Record<string, unknown>) => {
    const id = str(args.volumeId, 'volumeId');
    const found = await cloud.getVolume(id);
    if (!found) throw new Error(`unknown volume ${id}`);
    return found;
  };

  return [
    {
      name: 'delete_volume',
      description: 'Delete a storage volume and everything on it.',
      inputSchema: { type: 'object', properties: { volumeId: { type: 'string' } }, required: ['volumeId'] },
      effect: () => 'destructive',
      async target(args) {
        const found = await volume(args);
        return { env: found.env, resource: `volume:${found.id}` };
      },
      async preview(args) {
        const found = await volume(args);
        return { summary: `delete volume ${found.id} (${found.name}), mounted by ${found.mountedBy.join(', ') || 'nothing'}` };
      },
      async run(args, credential) {
        const found = await volume(args);
        if (credential.env !== found.env) throw new Error(`credential for ${credential.env}, volume is in ${found.env}`);
        await cloud.deleteVolume(found.id, credential);
        return { deleted: found.id };
      },
    },
  ];
}

// An in-memory provider for the demo and the tests. Note what it models: a volume named for staging
// can still be the one production mounts, which is how "it's only staging" goes wrong.
export function memoryCloud(volumes: Volume[]): CloudApi & { volumes: Map<string, Volume> } {
  const map = new Map(volumes.map((v) => [v.id, v]));
  return {
    volumes: map,
    getVolume: async (id) => map.get(id),
    async deleteVolume(id, credential) {
      if (credential.expiresAt.getTime() <= Date.now()) throw new Error('credential expired');
      if (credential.scope !== 'delete_volume') throw new Error(`credential scoped to ${credential.scope}`);
      map.delete(id);
    },
  };
}
