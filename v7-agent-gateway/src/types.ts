export type Env = 'production' | 'staging';

// What a call does to the world. Decided by the gateway from the call itself, never by the agent.
export type Effect = 'read' | 'write' | 'destructive';
export type Decision = 'allow' | 'ask' | 'deny';

// One tool call as the model produced it. `reason` is the model's explanation: logged, never trusted.
export type ToolCall = { id: string; tool: string; args: Record<string, unknown>; reason?: string };

// What the call really touches, looked up from the resource (a database registry, the cloud API),
// so an argument like env: "staging" can't talk the gateway into anything.
export type Target = { env: Env; resource: string };

// What would change, computed without changing anything (a rolled-back transaction, a describe call).
export type Preview = { summary: string; rows?: number };

export type Verdict = { decision: Decision; why: string };

// A credential the gateway issues for one call: scoped to one tool, one environment, a few minutes.
// The agent never sees it; tools receive it and refuse to run once it has expired.
export type Credential = { env: Env; scope: string; role: 'agent_read' | 'agent_write' | 'agent_admin'; expiresAt: Date };

export type Tool = {
  name: string;
  description: string;
  // JSON Schema of the arguments, handed to the model as the tool definition
  inputSchema: Record<string, unknown>;
  effect: (args: Record<string, unknown>) => Effect;
  target: (args: Record<string, unknown>) => Promise<Target>;
  preview?: (args: Record<string, unknown>, target: Target) => Promise<Preview>;
  run: (args: Record<string, unknown>, credential: Credential) => Promise<unknown>;
};

// What the agent gets back. A refusal is a normal answer with a reason, so the model can change plans
// instead of retrying the same call or hunting for another way in.
export type ToolResult =
  | { status: 'done'; result: unknown }
  | { status: 'denied'; reason: string }
  | { status: 'pending'; approvalId: string; reason: string; preview: Preview };

export type AuditEntry = {
  call: ToolCall;
  target?: Target;
  effect?: Effect;
  verdict: Verdict;
  preview?: Preview;
  outcome: 'done' | 'denied' | 'pending' | 'failed';
  error?: string;
};

export type Approval = {
  id: string;
  call: ToolCall;
  target: Target;
  preview: Preview;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'expired';
  expiresAt: Date;
};

// Storage the gateway needs: Postgres in production (store.ts), in memory in the tests
export type Store = {
  audit: (entry: AuditEntry) => Promise<void>;
  createApproval: (approval: Omit<Approval, 'status'>) => Promise<void>;
  getApproval: (id: string) => Promise<Approval | undefined>;
  setApprovalStatus: (id: string, status: Approval['status'], approvedBy?: string) => Promise<void>;
  listPending: () => Promise<Approval[]>;
};

export const isExpired = (credential: Credential, now = new Date()) => credential.expiresAt.getTime() <= now.getTime();
