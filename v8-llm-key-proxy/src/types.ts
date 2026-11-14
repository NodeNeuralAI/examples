export type KeyStatus = 'active' | 'suspended' | 'revoked';

// One key per app. The app never sees the provider key; it gets this instead.
export type AppKey = {
  id: string;
  app: string;
  hash: string; // sha256 of the secret; the secret itself is shown once and never stored
  models: string[]; // models this app may call
  maxOutputTokens: number; // hard cap on max_tokens
  ratePerMinute: number;
  dailyBudgetUsd: number;
  hourlyAlertUsd: number; // spend above this in the last hour suspends the key
  status: KeyStatus;
};

export type Message = { role: string; content: string };
export type ChatRequest = { model: string; messages: Message[]; max_tokens?: number; stream?: boolean };
export type Usage = { inputTokens: number; outputTokens: number };
export type ChatResponse = { body: unknown; usage: Usage };

export interface Upstream {
  chat(req: ChatRequest): Promise<ChatResponse>;
}

export type Reservation = { id: string; keyId: string; day: string; usd: number };

export interface Store {
  findKey(hash: string): Promise<AppKey | undefined>;
  setStatus(keyId: string, status: KeyStatus): Promise<void>;
  // Atomic: holds the worst-case cost against today's budget, or returns undefined when it would not fit
  reserve(key: AppKey, usd: number, now: Date): Promise<Reservation | undefined>;
  // Replaces the reservation with what the call really cost
  settle(r: Reservation, actualUsd: number, now: Date): Promise<void>;
  spentSince(keyId: string, since: Date): Promise<number>;
  log(entry: LogEntry): Promise<void>;
}

export type LogEntry = {
  keyId?: string;
  model?: string;
  status: number;
  reason: string;
  reservedUsd?: number;
  costUsd?: number;
  at: Date;
};
