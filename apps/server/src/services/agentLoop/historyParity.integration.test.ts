import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { stripAssistantReasoningForReplay } from '@lobechat/agent-runtime';
import { withContextReplays } from '@lobechat/context-engine';
import { parse } from '@lobechat/conversation-flow';
import { MessageGroupType, RequestTrigger, type UIChatMessage } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agents,
  documents,
  files,
  messageGroups,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  users,
} from '@/database/schemas';
import {
  ModelMessageSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import * as engine from '@/server/modules/Mecha/ContextEngineering';

import { redisService } from '../redis';
import { renderFollowUp } from './environment';
import { readHistoryRows } from './historyRows';
import { buildPrompt } from './modelContext';
import { payloadFor } from './modelInput';
import { planServices } from './planServices';

vi.mock('../file', { spy: true });

const db = await getTestDB();
const userId = 'parity-owner';
const agentId = 'parity-agent';
const topicId = 'tpc_parity';
const question = 'msg_parity_question';
const answer = 'msg_parity_answer';
let provider = 'anthropic';
let model = 'claude-sonnet-4-6';
const base = { agentId, topicId, userId };
const services = planServices({ db, userId }, false);

type LiveMessage = MessageInitShape<typeof ModelMessageSchema>;
type Insert = typeof messages.$inferInsert;
let clock = 0;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const row = (id: string, role: string, content: string, rest: Partial<Insert> = {}): Insert =>
  ({ ...base, content, createdAt: at(clock++), id, role, ...rest }) as Insert;

beforeEach(async () => {
  clock = 0;
  provider = 'anthropic';
  model = 'claude-sonnet-4-6';
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, systemRole: 'Be precise.', userId });
  await db.insert(topics).values({ agentId, id: topicId, userId });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
});

async function build(chatConfig: Record<string, unknown> = {}, live: LiveMessage[] = []) {
  const compiled = await buildPrompt({
    deps: { ...services, getMarketService: vi.fn() },
    input: {
      agentConfig: {
        chatConfig: { toolMode: 'chat', ...chatConfig },
        id: agentId,
        model,
        provider,
        systemRole: 'Be precise.',
      },
      resolvedAgentId: agentId,
    },
    params: { agentId, prompt: 'now', trigger: RequestTrigger.Chat },
    settings: { enableExpertise: false, globalMemoryEnabled: false, uninstalledBuiltinIds: [] },
    tools: [],
    turn: {
      assistantMessageId: answer,
      model,
      provider,
      requestTriggerMetadata: { trigger: RequestTrigger.Chat },
      topicId,
      userMessageId: question,
    },
  } as unknown as Parameters<typeof buildPrompt>[0]);
  const plan = create(PlanSchema, {
    contextJson: compiled.contextJson,
    materials: compiled.materials,
    route: { capabilities: ['text', 'tools', 'image'], model, provider, routeRef: 'route' },
  });
  const payload = await payloadFor(
    { plan, userId } as Parameters<typeof payloadFor>[0],
    create(StreamModelRequestSchema, {
      messages: [
        ...compiled.history.messages,
        ...live.map((message) => create(ModelMessageSchema, message)),
      ],
      model,
      plan,
      provider,
      systemRole: compiled.materials.map((m) => m.text).join('\n\n'),
    }),
  );
  return { compiled, payload: payload.messages };
}

/** The reference is the runtime's own pipeline: its query, `parse`, and the
 * same engine input, with only the messages exchanged. */
async function compare(chatConfig: Record<string, unknown> = {}, replaysThinking = false) {
  const spy = vi.spyOn(engine, 'serverMessagesEngine');
  const { compiled, payload } = await build(chatConfig);
  const [input] = spy.mock.calls[0];
  spy.mockRestore();
  const legacy = await services.messageModel.query(
    {
      agentId,
      pageSize: 1000,
      skipCompressedMembers: true,
      skipWorks: true,
      stableHeadChunkSize: 250,
      topicId,
      viewModelPluginState: true,
    } as Parameters<typeof services.messageModel.query>[0],
    { postProcessUrl: async (_path, file) => urls.get(file.id ?? '') ?? '' },
  );
  const flat = parse(legacy as UIChatMessage[]).flatList;
  const expected = await engine.serverMessagesEngine({
    ...input,
    messages: replaysThinking ? flat : stripAssistantReasoningForReplay(flat),
  });
  expect(payload).toEqual(expected.messages);
  return { compiled, payload, text: JSON.stringify(payload) };
}
const urls = new Map<string, string>();

const call = (id: string, name = 'read', args = '{"item":"a"}') => ({
  apiName: name,
  arguments: args,
  id,
  identifier: 'knowledge',
  type: 'mcp' as const,
});
async function tools(...items: [string, string, Record<string, unknown>?][]) {
  await db.insert(messagePlugins).values(
    items.map(([id, toolCallId, rest]) => ({
      apiName: 'read',
      arguments: '{"item":"a"}',
      id,
      identifier: 'knowledge',
      toolCallId,
      type: 'mcp',
      userId,
      ...rest,
    })),
  );
}

/** old question, answer with a call, result, closing answer */
async function round(n: number, parentId?: string) {
  await db.insert(messages).values([
    row(`msg_u${n}`, 'user', `question ${n}`, { parentId }),
    row(`msg_a${n}`, 'assistant', `calling ${n}`, {
      model,
      parentId: `msg_u${n}`,
      provider,
      tools: [call(`call_${n}`)],
    }),
    row(`msg_t${n}`, 'tool', `result ${n}`, { parentId: `msg_a${n}` }),
    row(`msg_z${n}`, 'assistant', `answer ${n}`, { model, parentId: `msg_t${n}`, provider }),
  ]);
  await tools([`msg_t${n}`, `call_${n}`]);
  return `msg_z${n}`;
}
const members = (n: number) => [`msg_u${n}`, `msg_a${n}`, `msg_t${n}`, `msg_z${n}`];
async function ask(parentId?: string, rest: Partial<Insert> = {}) {
  await db.insert(messages).values(row(question, 'user', 'now', { parentId, ...rest }));
}
async function group(id: string, summary: string, ids: string[]) {
  const rows = await db.select().from(messages).where(inArray(messages.id, ids));
  const createdAt = new Date(Math.max(...rows.map((item) => item.createdAt.getTime())));
  await db.insert(messageGroups).values({
    content: summary,
    createdAt,
    id,
    topicId,
    type: MessageGroupType.Compression,
    userId,
  });
  await db.update(messages).set({ messageGroupId: id }).where(inArray(messages.id, ids));
}

describe('the prompt of a turn equals the legacy prompt for the same conversation', () => {
  it('gives earlier thinking back only to a model that requires it', async () => {
    await db.insert(messages).values([
      row('msg_u', 'user', 'first'),
      row('msg_a', 'assistant', 'thinking', {
        model,
        parentId: 'msg_u',
        provider,
        reasoning: { content: 'a private thought', signature: 'signed' },
        tools: [call('call')],
      }),
      row('msg_t', 'tool', 'found', { parentId: 'msg_a' }),
    ]);
    await tools(['msg_t', 'call']);
    await ask('msg_t');
    // Most models are never given their earlier thinking back.
    const { text: plain } = await compare();
    expect(plain).not.toContain('a private thought');
    provider = 'deepseek';
    model = 'deepseek-reasoner';
    const { text } = await compare({}, true);
    expect(text).toContain('"signature":"signed"');
  });

  it('describes attachments and sends the picture', async () => {
    urls.clear();
    await db.insert(files).values([
      { fileType: 'image/png', id: 'file_pic', name: 'p.png', size: 3, url: 'k/p.png', userId },
      { fileType: 'text/plain', id: 'file_doc', name: 'd.txt', size: 3, url: 'k/d.txt', userId },
    ]);
    const { FileService } = await import('../file');
    vi.mocked(FileService).mockImplementation(function () {
      return {
        getFileAccessUrl: async ({ id }: { id: string }) => 'https://files.test/f/' + id,
      } as never;
    } as never);
    urls.set('file_pic', 'https://files.test/f/file_pic');
    urls.set('file_doc', 'https://files.test/f/file_doc');
    await db
      .insert(messages)
      .values([
        row('msg_u', 'user', 'look'),
        row('msg_a', 'assistant', 'seen', { model, parentId: 'msg_u', provider }),
      ]);
    await ask('msg_a');
    await db.insert(messagesFiles).values([
      { fileId: 'file_pic', messageId: 'msg_u', userId },
      { fileId: 'file_doc', messageId: question, userId },
    ]);
    const { text } = await compare();
    expect(text).toContain('files_info');
    expect(text).toContain('https://files.test/f/file_pic');
  });

  it.each([
    { model: 'claude-sonnet-4-6', provider: 'anthropic' },
    { model: 'deepseek-reasoner', provider: 'deepseek' },
  ])('keeps a long document and answers next to a picture $model may not see', async (route) => {
    ({ model, provider } = route);
    urls.clear();
    await db.insert(files).values([
      { fileType: 'image/png', id: 'file_pic', name: 'p.png', size: 3, url: 'k/p.png', userId },
      { fileType: 'text/plain', id: 'file_doc', name: 'd.txt', size: 3, url: 'k/d.txt', userId },
    ]);
    await db.insert(documents).values({
      content: 'x'.repeat(60_000) + 'END OF DOCUMENT',
      fileId: 'file_doc',
      fileType: 'text/plain',
      id: 'docs_long',
      source: 'k/d.txt',
      sourceType: 'file',
      totalCharCount: 60_015,
      totalLineCount: 1,
      userId,
    });
    const { FileService } = await import('../file');
    vi.mocked(FileService).mockImplementation(function () {
      return {
        getFileAccessUrl: async ({ id }: { id: string }) => 'https://files.test/f/' + id,
      } as never;
    } as never);
    for (const id of ['file_pic', 'file_doc']) urls.set(id, 'https://files.test/f/' + id);
    await ask();
    await db.insert(messagesFiles).values([
      { fileId: 'file_pic', messageId: question, userId },
      { fileId: 'file_doc', messageId: question, userId },
    ]);
    const { text } = await compare({}, provider === 'deepseek');
    expect(text).toContain('END OF DOCUMENT');
    expect(text.includes('"image_url"')).toBe(provider === 'anthropic');
  });

  it('counts history in rounds and never counts summarized messages', async () => {
    const first = await round(1);
    await group('mg_1', 'SUMMARY ONE', members(1));
    const second = await round(2, first);
    await ask(second);
    await compare({ enableHistoryCount: true, historyCount: 2 });
    await compare({ enableHistoryCount: true, historyCount: 20 });
  });

  it('keeps a user message that sits before the summary, and everything after it', async () => {
    const first = await round(1);
    const second = await round(2, first);
    // Compression spares the newest user message, which is older than the
    // answer that was summarized with the rest.
    await group('mg_1', 'SUMMARY ONE', [...members(1), 'msg_a2', 'msg_t2', 'msg_z2']);
    await ask(second);
    const { compiled, text } = await compare();
    const order = compiled.history.rows.map((item) => item.id);
    expect(order).toEqual(['msg_u2', 'mg_1', question]);
    expect(text).toContain('SUMMARY ONE');
    expect(text).toContain('question 2');
    expect(text).not.toContain('result 1');
  });

  it('uses every summary of a topic that was compressed more than once', async () => {
    const first = await round(1);
    await group('mg_1', 'SUMMARY ONE', members(1));
    const second = await round(2, first);
    await group('mg_2', 'SUMMARY TWO', members(2));
    const third = await round(3, second);
    await ask(third);
    const { compiled } = await compare();
    expect(compiled.history.rows.map((item) => item.id)).toEqual([
      'mg_1',
      'mg_2',
      ...members(3),
      question,
    ]);
  });
});

describe('a branch that leaves before the compression point', () => {
  const read = async () => {
    const { compiled } = await build();
    return compiled.history.rows.map((item) => item.id);
  };
  it('reads the original messages, not a summary of what came after it', async () => {
    const first = await round(1);
    const second = await round(2, first);
    await group('mg_1', 'SUMMARY ONE', [...members(1), ...members(2)]);
    await ask(first);
    expect(await read()).toEqual([...members(1), question]);
    await db.update(messages).set({ parentId: second }).where(eq(messages.id, question));
    expect(await read()).toEqual(['mg_1', question]);
  });

  it('does so when the retained user message is answered again', async () => {
    const first = await round(1);
    await round(2, first);
    await group('mg_1', 'SUMMARY ONE', [...members(1), 'msg_a2', 'msg_t2', 'msg_z2']);
    await db.update(messages).set({ content: 'x' }).where(eq(messages.id, 'msg_z2'));
    const rows = await readHistoryRows(
      {
        db,
        row: { appContext: { sourceMessageId: 'msg_u2' }, topicId, userId, workspaceId: null },
        state: { branchId: 'main' },
      },
      { messageModel: services.messageModel, resolveUrl: async () => '' },
    );
    expect(rows.map((item) => item.id)).toEqual([...members(1), 'msg_u2']);
  });

  it('reads the originals while a summary is still being written', async () => {
    const first = await round(1);
    await group('mg_1', '...', members(1));
    await ask(first);
    expect(await read()).toEqual([...members(1), question]);
  });
});

it.each([
  { model: 'claude-sonnet-4-6', provider: 'anthropic', thinks: false },
  { model: 'deepseek-reasoner', provider: 'deepseek', thinks: true },
])(
  'extends the same prefix with the steps of the live turn and a steer on $model',
  async (route) => {
    ({ model, provider } = route);
    const earlier = await round(1);
    await ask(earlier, { metadata: { sentAt: { time: at(5).toISOString(), timezone: 'UTC' } } });
    const spy = vi.spyOn(engine, 'serverMessagesEngine');
    const reasoning = { content: 'live thought', signature: 'live-signature' };
    const sentAt = { time: at(9).toISOString(), timezone: 'UTC' };
    const steer = 'one more thing';
    const live: LiveMessage[] = [
      {
        content: 'let me look',
        id: answer,
        provider,
        reasoning: reasoning.content,
        role: 'assistant',
        routeRef: 'route',
        signature: reasoning.signature,
        toolCalls: [
          { argumentsJson: '{"item":"a"}', id: 'live', name: 'knowledge____read____mcp' },
        ],
      },
      {
        content: 'live result',
        id: 'msg_live',
        name: 'knowledge____read____mcp',
        role: 'tool',
        toolCallId: 'live',
      },
      {
        content: await renderFollowUp('msg_steer', steer, { sentAt }),
        id: 'msg_steer',
        role: 'user',
      },
    ];
    const { payload, compiled } = await build({}, live);
    const [input] = spy.mock.calls[0];
    spy.mockRestore();
    // The same steps as the legacy runtime stores them before its next call.
    await db.insert(messages).values([
      row(answer, 'assistant', 'let me look', {
        model,
        parentId: question,
        provider,
        reasoning,
        tools: [call('live')],
      }),
      row('msg_live', 'tool', 'live result', { parentId: answer }),
      row('msg_steer', 'user', steer, { metadata: { sentAt }, parentId: 'msg_live' }),
    ]);
    await tools(['msg_live', 'live']);
    const rows = await services.messageModel.query({ agentId, topicId });
    const flat = parse(rows as UIChatMessage[]).flatList;
    const { snapshots } = await redisService.contextReplay.getMany(userId, [answer]);
    const expected = await engine.serverMessagesEngine({
      ...input,
      contextReplay: {
        ...input.contextReplay,
        committedSnapshot: undefined,
        invocationId: 'msg_second_step',
      } as typeof input.contextReplay,
      messages: withContextReplays(
        route.thinks ? flat : stripAssistantReasoningForReplay(flat),
        snapshots,
      ),
    });
    expect(payload).toEqual(expected.messages);
    expect(payload).toHaveLength(compiled.history.messages.length + 1 + live.length);
    expect(JSON.stringify(payload).includes('live thought')).toBe(route.thinks);
  },
);

it('drops whole chunks from the head of a very long topic, like the legacy window', async () => {
  const rows: Insert[] = [];
  let parentId: string | undefined;
  for (let n = 0; n < 1101; n++) {
    const id = 'msg_long_' + n;
    rows.push(row(id, n % 2 ? 'assistant' : 'user', 'm' + n, { parentId }));
    parentId = id;
  }
  await db.insert(messages).values(rows);
  await ask(parentId);
  const { compiled } = await compare();
  expect(compiled.history.rows[0].id).toBe('msg_long_250');
});
