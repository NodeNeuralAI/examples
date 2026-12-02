import { randomUUID } from 'node:crypto';
import { decide } from './policy.js';
import type { Credential, Effect, Preview, Store, Target, Tool, ToolCall, ToolResult } from './types.js';

// Credentials live for one call, not one session: a leaked one is useless minutes later
export const CREDENTIAL_TTL_MS = 5 * 60_000;
// A person answers within this window, or the request is dropped and the agent has to ask again
export const APPROVAL_TTL_MS = 15 * 60_000;

const ROLE: Record<Effect, Credential['role']> = { read: 'agent_read', write: 'agent_write', destructive: 'agent_admin' };

export const issueCredential = (target: Target, effect: Effect, scope: string, now = new Date()): Credential => ({
  env: target.env,
  scope,
  role: ROLE[effect],
  expiresAt: new Date(now.getTime() + CREDENTIAL_TTL_MS),
});

const samePreview = (a: Preview, b: Preview) => a.summary === b.summary && a.rows === b.rows;

// The only way the agent reaches anything real. Every call: look up the target, measure the change,
// decide, write the audit row, and only then run it with a credential made for this call alone.
export function createGateway(tools: Tool[], store: Store, clock = () => new Date()) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  async function run(tool: Tool, call: ToolCall, target: Target, effect: Effect): Promise<ToolResult> {
    const result = await tool.run(call.args, issueCredential(target, effect, tool.name, clock()));
    return { status: 'done', result };
  }

  async function execute(call: ToolCall): Promise<ToolResult> {
    const tool = byName.get(call.tool);
    if (!tool) {
      const reason = `unknown tool ${call.tool}`;
      await store.audit({ call, verdict: { decision: 'deny', why: reason }, outcome: 'denied' });
      return { status: 'denied', reason };
    }

    // Look it up, don't ask the agent: an unknown resource is an error, not "probably staging"
    let target: Target;
    let effect: Effect;
    let preview: Preview | undefined;
    try {
      effect = tool.effect(call.args);
      target = await tool.target(call.args);
      preview = effect === 'read' ? undefined : await tool.preview?.(call.args, target);
    } catch (err) {
      const reason = `could not check this call: ${(err as Error).message}`;
      await store.audit({ call, verdict: { decision: 'deny', why: reason }, outcome: 'denied' });
      return { status: 'denied', reason };
    }

    const verdict = decide(effect, target, preview);

    if (verdict.decision === 'deny') {
      await store.audit({ call, target, effect, verdict, preview, outcome: 'denied' });
      return { status: 'denied', reason: verdict.why };
    }

    if (verdict.decision === 'ask') {
      const approvalId = randomUUID();
      const shown = preview ?? { summary: JSON.stringify(call.args) };
      await store.createApproval({ id: approvalId, call, target, preview: shown, expiresAt: new Date(clock().getTime() + APPROVAL_TTL_MS) });
      await store.audit({ call, target, effect, verdict, preview, outcome: 'pending' });
      return { status: 'pending', approvalId, reason: verdict.why, preview: shown };
    }

    try {
      const result = await run(tool, call, target, effect);
      await store.audit({ call, target, effect, verdict, preview, outcome: 'done' });
      return result;
    } catch (err) {
      await store.audit({ call, target, effect, verdict, preview, outcome: 'failed', error: (err as Error).message });
      throw err;
    }
  }

  // A person approved request `id`. Runs the stored call only if it would still make the same change:
  // the approval is for those rows, not for whatever the call does by the time someone clicks.
  async function executeApproved(id: string, approvedBy: string): Promise<ToolResult> {
    const approval = await store.getApproval(id);
    if (!approval || approval.status !== 'pending') return { status: 'denied', reason: `no pending approval ${id}` };
    if (approval.expiresAt.getTime() <= clock().getTime()) {
      await store.setApprovalStatus(id, 'expired');
      return { status: 'denied', reason: 'the approval window closed; the agent must ask again' };
    }

    const { call } = approval;
    const tool = byName.get(call.tool)!;
    const effect = tool.effect(call.args);
    const target = await tool.target(call.args);
    const preview = (await tool.preview?.(call.args, target)) ?? { summary: JSON.stringify(call.args) };
    const verdict = { decision: 'allow' as const, why: `approved by ${approvedBy}` };

    if (target.env !== approval.target.env || target.resource !== approval.target.resource || !samePreview(preview, approval.preview)) {
      await store.setApprovalStatus(id, 'rejected', approvedBy);
      const reason = `the change is no longer the one that was approved (${approval.preview.summary} → ${preview.summary})`;
      await store.audit({ call, target, effect, verdict: { decision: 'deny', why: reason }, preview, outcome: 'denied' });
      return { status: 'denied', reason };
    }

    await store.setApprovalStatus(id, 'approved', approvedBy);
    try {
      const result = await run(tool, call, target, effect);
      await store.setApprovalStatus(id, 'executed', approvedBy);
      await store.audit({ call, target, effect, verdict, preview, outcome: 'done' });
      return result;
    } catch (err) {
      await store.audit({ call, target, effect, verdict, preview, outcome: 'failed', error: (err as Error).message });
      throw err;
    }
  }

  async function reject(id: string, rejectedBy: string) {
    await store.setApprovalStatus(id, 'rejected', rejectedBy);
  }

  return { execute, executeApproved, reject };
}

export type Gateway = ReturnType<typeof createGateway>;
