import './runtime.testHelper';

import { create, fromBinary } from '@bufbuild/protobuf';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  aiModels,
  documents,
  files,
  messageGroups,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  users,
} from '@/database/schemas';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  HistoryBaselineSchema,
  type ModelMessage,
  ModelMessageSchema,
  type StreamModelRequest,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';

import { modelRequests } from './execution/modelRequests';
import { streamModel } from './modelAdapter';
import { acquireRequest, createAdmissionFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', async (original) => ({
  ...(await original<object>()),
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('@lobechat/model-runtime', async (original) => ({
  ...(await original<object>()),
  consumeStreamUntilDone: vi.fn(),
}));
vi.mock('../file', () => ({
  FileService: class {
    getFileAccessUrl = async () => 'https://files.test/long.txt';
  },
}));
vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([...acquireRequest('one').capabilities, 'compaction.v1']),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-compaction-user';
const agentId = 'loop-compaction-agent';
const topicId = 'tpc_loop_compaction';
const question = 'msg_compaction_question';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  question,
  'msg_compaction_reply',
);
const words = (label: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${label} number ${index}`).join(', ');
const base = { agentId, topicId, userId };

/** `size` is roughly the tokens of each stored message. */
async function converse(pairs: number, size: number, age = 0) {
  const start = Date.now() - age - pairs * 2000;
  await db.insert(messages).values(
    Array.from({ length: pairs * 2 }, (_, index) => ({
      ...base,
      content: words('msg_old_' + index, Math.round(size / 5)),
      createdAt: new Date(start + index * 1000),
      id: 'msg_old_' + index,
      model: index % 2 ? 'model' : null,
      parentId: index ? 'msg_old_' + (index - 1) : null,
      provider: index % 2 ? 'provider' : null,
      role: index % 2 ? 'assistant' : 'user',
    })),
  );
  return 'msg_old_' + (pairs * 2 - 1);
}

async function begin(parentMessageId: string) {
  const { operationId: turnId } = await send({ appContext: { topicId }, parentMessageId });
  const claim = acquireRequest(turnId);
  claim.capabilities.push('compaction.v1');
  const acquired = await store.acquire(claim);
  let sent = 0;
  const request = (over: Partial<StreamModelRequest> = {}) =>
    ({
      ...template,
      attemptId: 'attempt-' + ++sent,
      requestKey: 'request-' + sent,
      planDigest: 'digest-' + sent,
      ...over,
    }) as StreamModelRequest;
  const template = {
    ...create(StreamModelRequestSchema, { turnId }),
    epoch: 1n,
    iterationNo: 1,
    messages: acquired.messages,
    model: acquired.model,
    plan: acquired.plan,
    provider: acquired.provider,
    systemRole: acquired.systemRole,
  };
  const sync = async (baseline = acquired.baseline) => {
    const { history } = await store.sync(
      create(SyncRequestSchema, {
        baseline,
        epoch: 1n,
        historyRev: acquired.historyRev,
        lastApplied: 1n,
        turnId,
        versions: acquired.plan?.versions,
        workerId: 'worker',
      }),
    );
    return history.length ? fromBinary(HistoryBaselineSchema, history) : undefined;
  };
  return { acquired, request, sync, turnId };
}
const stream = async (request: StreamModelRequest) =>
  (await Array.fromAsync(streamModel(db, store, request, new AbortController().signal))).at(-1)!;
const groups = () => db.select().from(messageGroups).where(eq(messageGroups.topicId, topicId));
const grouped = async () =>
  (
    await db
      .select({ group: messages.messageGroupId, id: messages.id })
      .from(messages)
      .where(eq(messages.topicId, topicId))
  ).flatMap((row) => (row.group ? [row.id] : []));
const text = (payload: ChatStreamPayload) => JSON.stringify(payload.messages);

beforeEach(async () => {
  chat.mockReset().mockImplementation(async (_, { callback }) => {
    await callback?.onText?.('THE SUMMARY');
    await callback?.onCompletion?.({
      finishReason: 'stop',
      text: 'THE SUMMARY',
      usage: { totalInputTokens: 100, totalOutputTokens: 10, totalTokens: 110 },
    });
  });
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, systemRole: 'role' });
  await db.insert(aiModels).values({
    abilities: { functionCall: true },
    enabled: true,
    id: 'model',
    providerId: 'provider',
    userId,
  });
  await db.insert(topics).values({ agentId, id: topicId, metadata: { harness: 'go-v1' }, userId });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

it('sends a conversation below the threshold as it is', async () => {
  const { acquired, request } = await begin(await converse(10, 1000));
  expect(acquired.plan?.features).toContain('compaction.v1');
  expect(await stream(request())).toMatchObject({ complete: true, finishReason: 'stop' });
  expect(chat).toHaveBeenCalledTimes(1);
  expect(await groups()).toHaveLength(0);
});

it('summarizes a long conversation before the request that would exceed the threshold', async () => {
  const { request, sync, turnId } = await begin(await converse(30, 1200, 3_000_000));
  expect(await stream(request())).toMatchObject({
    complete: true,
    evidence: { disposition: 'not_sent', errorClass: 'compaction_required' },
  });
  // Asking costs nothing and reserves nothing.
  expect(chat).not.toHaveBeenCalled();
  expect(await modelRequests(db, turnId)).toHaveLength(0);

  const done = await stream(request({ purpose: 'compaction' }));
  expect(done).toMatchObject({ complete: true, evidence: { disposition: 'sent' } });
  expect(done.errorMessage).toBeFalsy();
  expect(done.usage).toMatchObject({ inputTokens: 100n, outputTokens: 10n });
  expect(chat).toHaveBeenCalledTimes(1);
  const [group] = await groups();
  expect(group.content).toBe('THE SUMMARY');
  expect(await modelRequests(db, turnId)).toMatchObject([
    { purpose: 'compaction', status: 'completed' },
  ]);

  const history = (await sync())!;
  const kept = await grouped();
  expect(kept).toContain('msg_old_0');
  expect(kept).not.toContain(question);
  // The recent steps stay word for word after the summary.
  expect(kept).not.toContain('msg_old_59');
  const ids = history.messages.map((item) => item.id);
  expect(ids[0]).toBe(group.id);
  expect(ids).toContain('msg_old_59');
  expect(ids).toContain(question);
  expect(ids).not.toContain('msg_old_0');
  expect(await sync(history.digest)).toBeUndefined();

  chat.mockClear();
  expect(await stream(request({ messages: history.messages }))).toMatchObject({
    finishReason: 'stop',
  });
  expect(text(chat.mock.calls[0][0])).toContain('THE SUMMARY');
  expect(text(chat.mock.calls[0][0])).not.toContain('msg_old_0 number 1,');
  // A successor starts from the shortened history too.
  const next = acquireRequest(turnId, 1n, 2n);
  next.capabilities.push('compaction.v1');
  const successor = await store.acquire(next);
  expect(successor.messages).toEqual(history.messages);
  expect(successor.baseline).toBe(history.digest);
});

it('asks the same model over the same prefix while its cache is warm', async () => {
  const { acquired, request } = await begin(await converse(30, 1200));
  await stream(request());
  await stream(request({ purpose: 'compaction' }));
  const [summary] = chat.mock.calls[0];
  expect(summary.model).toBe('model');
  chat.mockClear();
  // The step whose summary was just written is sent as it was.
  await stream(request({ messages: acquired.messages }));
  const [step] = chat.mock.calls[0];
  expect(summary.messages.slice(0, -1)).toEqual(step.messages);
  expect(summary.messages.at(-1)?.role).toBe('user');
});

it('goes on with the full history when no summary could be written', async () => {
  const { acquired, request, sync } = await begin(await converse(30, 1200, 3_000_000));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  chat.mockRejectedValue(new Error('unavailable'));
  await stream(request());
  const failed = await stream(request({ purpose: 'compaction' }));
  expect(failed.complete).toBe(true);
  expect(failed.errorMessage).toBeFalsy();
  expect(await groups()).toHaveLength(0);
  expect(await grouped()).toEqual([]);
  expect(await sync()).toBeUndefined();

  chat.mockReset().mockImplementation(async (_, { callback }) => {
    await callback?.onText?.('answer');
    await callback?.onCompletion?.({ finishReason: 'stop', text: 'answer' });
  });
  // The same step does not try again.
  expect(await stream(request({ messages: acquired.messages }))).toMatchObject({
    finishReason: 'stop',
  });
  expect(chat).toHaveBeenCalledTimes(1);
});

it('drops a summary of a message that was corrected while it was written', async () => {
  const { request, sync } = await begin(await converse(30, 1200, 3_000_000));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await stream(request());
  const answer = chat.getMockImplementation()!;
  chat.mockImplementationOnce(async (...args) => {
    await db
      .update(messages)
      .set({ content: 'the corrected number' })
      .where(eq(messages.id, 'msg_old_0'));
    await answer(...args);
  });
  expect((await stream(request({ purpose: 'compaction' }))).complete).toBe(true);
  expect(await groups()).toHaveLength(0);
  expect(await grouped()).toEqual([]);
  expect(await sync()).toBeUndefined();
});

it('summarizes a conversation from a channel', async () => {
  const { request, turnId } = await begin(await converse(30, 1200, 3_000_000));
  const requesterId = userId;
  await db
    .update(topics)
    .set({ senderId: requesterId, trigger: CHANNEL_TOPIC_TRIGGER })
    .where(eq(topics.id, topicId));
  await db
    .update(agentOperations)
    .set({
      appContext: {
        channelBinding: { executionUserId: userId, kind: 'connected', requesterId, version: 1 },
      },
    })
    .where(eq(agentOperations.id, turnId));
  await stream(request());
  await stream(request({ purpose: 'compaction' }));
  expect(await groups()).toMatchObject([{ content: 'THE SUMMARY' }]);
});

it('takes over a summary whose worker was lost before the history was replaced', async () => {
  const { request, sync } = await begin(await converse(30, 1200, 3_000_000));
  vi.spyOn(store, 'replaceHistory').mockRejectedValueOnce(new Error('lost'));
  await expect(stream(request({ purpose: 'compaction' }))).rejects.toThrow('lost');
  expect(await groups()).toHaveLength(1);
  expect(await sync()).toBeUndefined();

  chat.mockClear();
  await stream(request({ purpose: 'compaction' }));
  expect(chat).not.toHaveBeenCalled();
  expect(await groups()).toHaveLength(1);
  expect((await sync())!.messages[0].id).toBe((await groups())[0].id);
});

const pluginOf = (id: string, toolCallId: string) => ({
  apiName: 'read',
  arguments: '{}',
  id,
  identifier: 'notes',
  toolCallId,
  type: 'builtin' as const,
  userId,
});

/** Steps this turn has already taken, stored the way the worker stores them. */
async function steps(turnId: string, count: number, size: number, pending?: number) {
  const live: ModelMessage[] = [];
  let parentId = 'msg_compaction_reply';
  for (let step = 1; step <= count; step++) {
    const answer = step === 1 ? parentId : `msg_step_${step}`;
    const result = `msg_result_${step}`;
    const status = step === pending ? 'pending' : 'completed';
    const value = {
      ...base,
      content: `step ${step}`,
      createdAt: new Date(Date.now() + step * 1000),
      metadata: { loopLink: { ids: [`model-${step}`], iterationNo: step, turnId } },
      model: 'model',
      parentId: step === 1 ? question : parentId,
      provider: 'provider',
      role: 'assistant',
      tools: [
        {
          apiName: 'read',
          arguments: '{}',
          id: `call_${step}`,
          identifier: 'notes',
          type: 'builtin',
        },
      ],
    };
    if (step === 1)
      await db
        .update(messages)
        .set(value as Partial<typeof messages.$inferInsert>)
        .where(eq(messages.id, answer));
    else await db.insert(messages).values({ ...value, id: answer } as typeof messages.$inferInsert);
    await db.insert(messages).values({
      ...base,
      content: words(`result_${step}`, Math.round(size / 5)),
      createdAt: new Date(Date.now() + step * 1000 + 500),
      id: result,
      metadata: {
        loopAction: { actionId: `action-${step}`, ownerTurn: turnId, status, version: 1 },
        loopLink: { ids: [`action-${step}/1`], turnId },
      } as object,
      parentId: answer,
      role: 'tool',
    });
    await db.insert(messagePlugins).values(pluginOf(result, `call_${step}`));
    parentId = result;
    live.push(
      create(ModelMessageSchema, {
        content: `step ${step}`,
        id: `model-${step}`,
        role: 'assistant',
        toolCalls: [{ argumentsJson: '{}', id: `call_${step}`, name: 'read' }],
      }),
      create(ModelMessageSchema, {
        content: words(`result_${step}`, Math.round(size / 5)),
        id: `action-${step}/1`,
        role: 'tool',
        toolCallId: `call_${step}`,
      }),
    );
  }
  return live;
}

it('cuts inside the running turn and tells the worker which steps are gone', async () => {
  const { acquired, request, sync, turnId } = await begin(await converse(2, 200, 3_000_000));
  const live = await steps(turnId, 12, 6000);
  const at = { iterationNo: 13, messages: [...acquired.messages, ...live] };
  expect(await stream(request(at))).toMatchObject({
    evidence: { errorClass: 'compaction_required' },
  });
  expect(await stream(request({ ...at, purpose: 'compaction' }))).toMatchObject({
    evidence: { disposition: 'sent' },
  });
  const history = (await sync())!;
  const gone = await grouped();
  // The question stays, and a call is never parted from its result.
  expect(gone).not.toContain(question);
  expect(gone).toContain('msg_result_1');
  expect(gone).not.toContain('msg_result_12');
  const covered = new Set(history.coveredIds);
  for (let step = 1; step <= 12; step++) {
    expect(covered.has(`model-${step}`)).toBe(gone.includes(`msg_result_${step}`));
    expect(covered.has(`action-${step}/1`)).toBe(gone.includes(`msg_result_${step}`));
  }
  const ids = history.messages.map((item) => item.id).filter((id) => !id.startsWith('context:'));
  expect(ids).toEqual([question, (await groups())[0].id]);

  const messagesAfter = [...history.messages, ...live.filter((item) => !covered.has(item.id))];
  chat.mockClear();
  expect(await stream(request({ iterationNo: 13, messages: messagesAfter }))).toMatchObject({
    finishReason: 'stop',
  });
  expect(text(chat.mock.calls[0][0])).not.toContain('result_1 number 3,');
  expect(text(chat.mock.calls[0][0])).toContain('result_12 number 3,');
});

it('never folds a call somebody still has to approve', async () => {
  const { acquired, request, turnId } = await begin(await converse(2, 200, 3_000_000));
  const live = await steps(turnId, 12, 6000, 2);
  await stream(
    request({
      iterationNo: 13,
      messages: [...acquired.messages, ...live],
      purpose: 'compaction',
    }),
  );
  const gone = await grouped();
  expect(gone).toContain('msg_result_1');
  expect(gone).toContain('msg_result_3');
  expect(gone).not.toContain('msg_step_2');
  expect(gone).not.toContain('msg_result_2');
});

it('merges the previous summary into the next one', async () => {
  const first = await begin(await converse(30, 1200, 3_000_000));
  await stream(first.request({ purpose: 'compaction' }));
  const history = (await first.sync())!;
  const live = await steps(first.turnId, 12, 9000);
  chat.mockClear();
  await stream(
    first.request({
      iterationNo: 13,
      messages: [...history.messages, ...live],
      purpose: 'compaction',
    }),
  );
  expect(chat).toHaveBeenCalledTimes(1);
  expect(await groups()).toHaveLength(1);
  expect(await grouped()).toContain('msg_old_0');
  const next = (await first.sync(history.digest))!;
  expect(next.messages.filter((item) => item.id.startsWith('mg_'))).toHaveLength(1);
});

it('shortens a long attachment before it summarizes anything', async () => {
  const parent = await converse(1, 100, 3_000_000);
  await db.insert(files).values({
    fileType: 'text/plain',
    id: 'file_compaction',
    name: 'long.txt',
    size: 1,
    url: 'long.txt',
    userId,
  });
  await db.insert(documents).values({
    content: words('attachment', 40_000),
    fileId: 'file_compaction',
    fileType: 'text/plain',
    id: 'docs_compaction',
    source: 'long.txt',
    sourceType: 'file',
    totalCharCount: 1,
    totalLineCount: 1,
    userId,
  });
  await db
    .insert(messagesFiles)
    .values({ fileId: 'file_compaction', messageId: 'msg_old_0', userId });
  const { acquired } = await begin(parent);
  const sent = acquired.messages
    .flatMap((item) => [item.content, ...item.parts.map((part) => part.text)])
    .join();
  expect(sent).toContain('attachment number 1,');
  expect(sent).not.toContain('attachment number 39999');
  expect(await groups()).toHaveLength(0);
});
