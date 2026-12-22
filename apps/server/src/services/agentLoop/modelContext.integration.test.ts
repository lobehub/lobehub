import { create } from '@bufbuild/protobuf';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agents, messagePlugins, messages, topics, users } from '@/database/schemas';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import * as engine from '@/server/modules/Mecha/ContextEngineering';

import { loadSpine } from './loadSpine';
import { buildPrompt } from './modelContext';
import { payloadFor } from './modelInput';
import { planServices } from './planServices';

const db = await getTestDB();
const userId = 'prompt-owner';
const agentId = 'prompt-agent';
const topicId = 'tpc_prompt';
const userMessageId = 'msg_question';
const assistantMessageId = 'msg_answer';
const prompt = 'A real question';
const systemRole = 'Give precise answers.';
const scope = { db, userId };
const source = { db, row: { userId, workspaceId: null, topicId }, state: { branchId: 'selected' } };

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, systemRole });
  await db.insert(topics).values({ id: topicId, userId, agentId });
  await db
    .insert(messages)
    .values({ id: userMessageId, role: 'user', userId, agentId, topicId, content: prompt });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
});

async function project(model: string, provider: string) {
  const build = vi.spyOn(engine, 'serverMessagesEngine');
  const compiled = await buildPrompt({
    deps: { ...planServices(scope, false), getMarketService: vi.fn() },
    params: { agentId, prompt, trigger: RequestTrigger.Chat },
    input: {
      agentConfig: { id: agentId, systemRole, model, provider, chatConfig: { toolMode: 'chat' } },
      resolvedAgentId: agentId,
    },
    turn: {
      assistantMessageId,
      userMessageId,
      model,
      provider,
      topicId,
      requestTriggerMetadata: { trigger: RequestTrigger.Chat },
    },
    settings: { enableExpertise: false, globalMemoryEnabled: false, uninstalledBuiltinIds: [] },
    tools: [],
  } as unknown as Parameters<typeof buildPrompt>[0]);
  const plan = create(PlanSchema, {
    ...compiled,
    route: { model, provider, capabilities: ['text', 'tools'], reservedOutput: 4096n },
  });
  const history = await loadSpine(source, plan, userMessageId);
  const system = plan.materials.map((m) => m.text).join('\n\n');
  const request = create(StreamModelRequestSchema, {
    model,
    provider,
    plan,
    systemRole: system,
    messages: history,
  });
  const owner = { userId, plan } as Parameters<typeof payloadFor>[1];
  const payload = await payloadFor(db, owner, request);
  const actual = await build.mock.results[0].value;
  expect(payload.messages).toEqual(actual.messages);
  expect(JSON.stringify(payload.messages)).toContain('runtime_configuration');
  expect(JSON.stringify(payload.messages)).toContain(systemRole);
  expect(JSON.stringify(payload.messages)).toContain(prompt);
  expect(payload.max_tokens).not.toBe(4096);
  expect((await payloadFor(db, owner, request)).messages).toEqual(payload.messages);
  expect(await loadSpine(source, plan, userMessageId)).toEqual(history);
  expect(build).toHaveBeenCalledTimes(1);
  return payload.messages;
}
it('freezes one legacy MessagesEngine result and reloads its ordered text without a second build', async () => {
  await project('claude-sonnet-4-6', 'anthropic');
});
it.each([
  ['anthropic', 'claude-sonnet-4-6'],
  ['openai', 'gpt-5.6'],
  ['deepseek', 'deepseek-v4-pro'],
])(
  'matches legacy %s fields with an MCP history and a timed user turn',
  async (provider, model) => {
    const base = { topicId, userId, agentId };
    const action = {
      id: 'lookup',
      identifier: 'knowledge',
      apiName: 'read',
      type: 'mcp',
      arguments: '{"item":"a"}',
    };
    const content = 'Already fetched';
    await db.insert(messages).values([
      { ...base, id: 'msg_prev', role: 'user', content: 'Find it' },
      {
        ...base,
        id: 'msg_model',
        role: 'assistant',
        model,
        provider,
        content: 'Reading',
        tools: [action],
        parentId: 'msg_prev',
      },
      { ...base, id: 'msg_lookup', role: 'tool', content, parentId: 'msg_model' },
    ]);
    await db.insert(messagePlugins).values({
      id: 'msg_lookup',
      userId,
      type: 'mcp',
      identifier: action.identifier,
      apiName: action.apiName,
      toolCallId: action.id,
      state: { summary: 'hidden summary', status: 'completed' },
    });
    await db
      .update(messages)
      .set({
        parentId: 'msg_lookup',
        metadata: {
          sentAt: { time: '2026-02-02T03:00:00+00:00', timezone: 'UTC' },
          agentSender: { agentId: 'other', name: 'Colleague', hop: 1, topicId: 'sender-topic' },
        },
      })
      .where(eq(messages.id, userMessageId));
    const payload = await project(model, provider);
    expect(payload.find((message) => message.role === 'tool')).toMatchObject({
      content,
      tool_call_id: action.id,
    });
    expect(JSON.stringify(payload)).not.toContain('hidden summary');
    expect(JSON.stringify(payload)).toContain('user_sent_at');
    expect(JSON.stringify(payload)).toContain('Colleague');
  },
);
