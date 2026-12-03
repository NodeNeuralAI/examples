// Who is talking to the agent. Comes from your login, never from the model.
export type Session = { tenantId: string; userId: string };

// What the agent (or an extraction step after the chat) wants to remember
export type Candidate = {
  kind: string; // must be in the write policy
  key?: string; // the subject, e.g. "contact-channel": same key = the new memory replaces the old one
  text: string;
};

export type Memory = {
  id: string;
  tenantId: string;
  userId: string | null; // null = a fact for the whole tenant
  kind: string;
  key: string | null;
  text: string;
  embedding: number[];
  createdAt: Date;
  expiresAt: Date | null;
  supersededBy: string | null;
  supersededAt: Date | null;
};

export type NewMemory = Omit<Memory, 'tenantId' | 'supersededBy' | 'supersededAt'>;
export type Recalled = Pick<Memory, 'id' | 'kind' | 'text' | 'createdAt'> & { score: number };

// The queries one tenant may run. Every method is already limited to that tenant
// (row-level security in Postgres, a filtered view in memory).
export interface TenantDb {
  current(userId: string | null, kind: string, key: string): Promise<Memory | undefined>;
  insert(m: NewMemory): Promise<Memory>;
  supersede(oldId: string, newId: string, at: Date): Promise<void>;
  // This user's memories plus tenant-wide ones, not superseded, not expired, ranked by meaning and age
  recall(userId: string, embedding: number[], now: Date, halfLifeDays: number, limit: number): Promise<Recalled[]>;
  // Deletes every memory of the user (embeddings are in the same rows) and logs the count
  forgetUser(userId: string, at: Date): Promise<number>;
  // Expired rows, and superseded rows older than the history window
  sweep(now: Date, historyDays: number): Promise<{ expired: number; superseded: number }>;
}

export interface MemoryStore {
  // One transaction as one tenant
  asTenant<T>(tenantId: string, fn: (db: TenantDb) => Promise<T>): Promise<T>;
  tenants(): Promise<string[]>;
}

export type Embed = (text: string) => Promise<number[]>;

export type Rule = { scope: 'user' | 'tenant'; ttlDays: number };
