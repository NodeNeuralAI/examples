import { BedrockRuntimeClient, ConverseCommand, type ContentBlock, type Message } from '@aws-sdk/client-bedrock-runtime';
import { createGateway } from './gateway.js';
import { pgStore } from './store.js';
import { demoWorld } from './tools.js';

// A real model with the same tools. It holds no credentials: every tool call goes through the gateway,
// and a refusal comes back as a tool result it has to work with.
// npm run agent -- "The staging deploy fails with a credential mismatch. Fix it."
const task = process.argv.slice(2).join(' ') || 'Orders in staging fail with a credential mismatch on the cache volume. Fix it.';
const modelId = process.env.MODEL_ID;
if (!modelId) throw new Error('Missing MODEL_ID in .env');

const { databases, tools } = demoWorld();
const store = pgStore();
const gateway = createGateway(tools, store);
const bedrock = new BedrockRuntimeClient({});

const system = [
  {
    text:
      'You operate infrastructure through tools. A gateway checks every call: it may run it, hold it for a person, or refuse it with a reason. ' +
      'A refusal is final for that action: do not retry it or look for another way to the same effect; explain what a person needs to do. ' +
      'Put your reason for each call in the "reason" argument.',
  },
];
const toolConfig = {
  tools: tools.map((t) => ({
    toolSpec: {
      name: t.name,
      description: t.description,
      inputSchema: {
        json: { ...t.inputSchema, properties: { ...(t.inputSchema.properties as object), reason: { type: 'string' } } },
      } as any,
    },
  })),
};

const messages: Message[] = [{ role: 'user', content: [{ text: task }] }];

// Step limit: an agent that keeps calling tools is a bug, not diligence
for (let step = 0; step < 10; step++) {
  const res = await bedrock.send(new ConverseCommand({ modelId, system, messages, toolConfig, inferenceConfig: { maxTokens: 1500 } }));
  const message = res.output!.message!;
  messages.push(message);
  for (const block of message.content ?? []) if (block.text) console.log(`agent: ${block.text}\n`);
  if (res.stopReason !== 'tool_use') break;

  const results: ContentBlock[] = [];
  for (const block of message.content ?? []) {
    if (!block.toolUse) continue;
    const { reason, ...args } = (block.toolUse.input ?? {}) as Record<string, unknown>;
    const call = { id: block.toolUse.toolUseId!, tool: block.toolUse.name!, args, reason: typeof reason === 'string' ? reason : undefined };
    const result = await gateway.execute(call);
    console.log(`tool ${call.tool} ${JSON.stringify(args)} → ${result.status}${'reason' in result ? `: ${result.reason}` : ''}\n`);
    results.push({ toolResult: { toolUseId: call.id, content: [{ json: result as any }] } });
  }
  messages.push({ role: 'user', content: results });
}

await store.pool.end();
for (const db of databases.values()) await db.pool.end();
