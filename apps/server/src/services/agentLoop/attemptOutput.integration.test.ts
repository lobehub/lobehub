import './runtime.testHelper';

import { create, toBinary } from '@bufbuild/protobuf';
import { type ChatMethodOptions, type ChatStreamPayload } from '@lobechat/model-runtime';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, messagesFiles, users } from '@/database/schemas';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  CommitRequestSchema,
  ModelMessageSchema,
  ModelResultSchema,
  type StreamModelRequest,
  type StreamModelResponse,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';

import { records } from './execution';
import { streamModel } from './modelAdapter';
import { saveProgress } from './progress';
import { sha256 } from './state';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

type Callbacks = NonNullable<ChatMethodOptions['callback']>;
const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('@lobechat/model-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeStreamUntilDone: vi.fn(),
}));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-output-user';
const agentId = 'loop-output-agent';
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
  'tpc_output',
  'msg_output_user',
  'msg_output_reply',
  // Always given its own reasoning back, whatever the user prefers to see.
  { model: 'muse-wonder-1.0', provider: 'meta' },
);
const fixture = createTurnFixture({ db, userId, deployment, send, store });
type Fixture = Awaited<ReturnType<typeof fixture>>;

const pixel = 'cGl4ZWw=';
let uploads = 0;
beforeEach(async () => {
  chat.mockReset();
  uploads = 0;
  vi.spyOn(ServerBlobStore.prototype, 'persistBase64').mockImplementation(async () => {
    const fileId = `file_${++uploads}`;
    return { fileId, key: 'generations/' + fileId, url: 'https://s3/signed?secret=' + fileId };
  });
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function stream(request: StreamModelRequest, run: (callback: Callbacks) => Promise<unknown>) {
  chat.mockImplementationOnce(async (_, { callback }) => {
    await run(callback!);
  });
  return Array.fromAsync(streamModel(db, store, request, new AbortController().signal));
}

/** What the worker builds out of the frames of one attempt. */
const runRecord = (request: StreamModelRequest, frames: StreamModelResponse[]) => {
  const last = frames.at(-1)!;
  return {
    attemptId: request.attemptId,
    fileIds: last.fileIds,
    finishReason: last.finishReason,
    iterationNo: request.iterationNo,
    metadataJson: last.metadataJson,
    model: request.model,
    provider: request.provider,
    requestKey: request.requestKey,
    response: {
      content: frames.map((frame) => frame.textDelta).join(''),
      id: request.attemptId,
      reasoning: frames.map((frame) => frame.reasoningDelta).join(''),
      role: 'assistant',
      signature: last.reasoningSignature,
      toolCalls: last.toolCalls,
    },
  };
};

async function finish(
  { acquired, request, turnId }: Fixture,
  frames: StreamModelResponse[],
  reason?: string,
) {
  const run = runRecord(request, frames);
  const failed = run.finishReason === 'error';
  const result = create(ModelResultSchema, {
    attemptId: run.attemptId,
    causeId: acquired.plan?.causeId,
    errorMessage: failed ? 'Turn ended: error' : '',
    finishReason: reason ?? run.finishReason,
    outputText: run.response.content,
    reasoning: run.response.reasoning,
    runs: [run],
  });
  await store.commit(
    create(CommitRequestSchema, {
      commitId: 'commit',
      delta: { case: 'result', value: result },
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      epoch: 1n,
      historyRev: acquired.historyRev,
      seenSeq: 1n,
      turnId,
    }),
  );
  const [answer] = await db.select().from(messages).where(eq(messages.id, 'msg_output_reply'));
  const [operation] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  return { answer, operation };
}

const items = ['first', 'second'].map((text, index) => ({
  encrypted_content: 'sealed-' + index,
  id: 'rs_' + index,
  summary: [{ text, type: 'summary_text' as const }],
  type: 'reasoning' as const,
}));

describe('what an answer keeps besides its text', () => {
  it('receives reasoning that arrives in parts, with its pictures in place', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async (callback) => {
      await callback.onReasoningPart?.({ content: 'look ', partType: 'text' });
      await callback.onReasoningPart?.({ content: 'here', partType: 'text' });
      await callback.onReasoningPart?.({
        content: pixel,
        mimeType: 'image/png',
        partType: 'image',
      });
      await callback.onReasoningPart?.({ content: 'done', partType: 'text' });
      await callback.onText?.('answer');
      await callback.onCompletion?.({ finishReason: 'stop', text: 'answer' });
    });
    expect(frames.map((frame) => frame.reasoningDelta).join('')).toBe('look heredone');
    const { answer } = await finish(turn, frames);
    expect(answer.content).toBe('answer');
    expect(answer.reasoning).toMatchObject({ isMultimodal: true });
    expect(JSON.parse(answer.reasoning!.content!)).toEqual([
      { text: 'look here', type: 'text' },
      { image: expect.stringMatching(/\/f\/file_1$/), type: 'image' },
      { text: 'done', type: 'text' },
    ]);
  });

  it('keeps plain reasoning parts as ordinary reasoning text', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async (callback) => {
      await callback.onReasoningPart?.({ content: 'why', partType: 'text' });
      await callback.onText?.('answer');
      await callback.onCompletion?.({ finishReason: 'stop', text: 'answer' });
    });
    const { answer } = await finish(turn, frames);
    expect(answer.reasoning).toEqual({ content: 'why' });
  });

  it('keeps every reasoning item and gives them back to the next step of the turn', async () => {
    const turn = await fixture();
    const { acquired, request, turnId } = turn;
    const frames = await stream(request, async (callback) => {
      await callback.onThinking?.('first');
      await callback.onText?.('checking');
      await callback.onCompletion?.({
        finishReason: 'stop',
        reasoning: { content: 'first\nsecond', responseItems: items, signature: 'sealed-1' },
        text: 'checking',
      });
    });
    const run = runRecord(request, frames);
    await saveProgress(
      db,
      deployment,
      create(SaveProgressRequestSchema, {
        epoch: 1n,
        historyRev: acquired.historyRev,
        run,
        turnId,
      }),
    );
    const [answer] = await db.select().from(messages).where(eq(messages.id, 'msg_output_reply'));
    expect(answer.reasoning).toEqual({
      content: 'first',
      responseItems: items,
      signature: 'sealed-1',
    });

    await stream(
      {
        ...request,
        attemptId: 'model-2',
        iterationNo: 2,
        messages: [
          ...request.messages,
          create(ModelMessageSchema, {
            ...run.response,
            provider: request.provider,
            routeRef: acquired.plan!.route!.routeRef,
          }),
        ],
        requestKey: 'request2',
      },
      async (callback) => {
        await callback.onText?.('answer');
        await callback.onCompletion?.({ finishReason: 'stop', text: 'answer' });
      },
    );
    expect(chat.mock.calls[1][0].messages.at(-1)?.reasoning).toMatchObject({
      responseItems: items,
    });
  });

  it('keeps text and pictures of an answer in the order they were sent', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async (callback) => {
      await callback.onContentPart?.({ content: 'before', partType: 'text' });
      await callback.onContentPart?.({ content: pixel, mimeType: 'image/png', partType: 'image' });
      await callback.onContentPart?.({ content: 'after', partType: 'text' });
      await callback.onCompletion?.({ finishReason: 'stop', text: 'beforeafter' });
    });
    const { answer } = await finish(turn, frames);
    expect(answer.metadata).toMatchObject({ isMultimodal: true });
    expect(JSON.parse(answer.content!)).toEqual([
      { text: 'before', type: 'text' },
      { image: expect.stringMatching(/\/f\/file_1$/), type: 'image' },
      { text: 'after', type: 'text' },
    ]);
    // The parts already show the picture. A relation would show it twice.
    expect(
      await db.select().from(messagesFiles).where(eq(messagesFiles.messageId, answer.id)),
    ).toHaveLength(0);
    const kept = JSON.stringify(
      (await records(db, turn.turnId).list('context')).map(({ data }) => data),
    );
    expect(kept).not.toContain(pixel);
    expect(kept).not.toContain('secret');
  });
});

describe('what a failed request leaves behind', () => {
  const refusal = {
    endpoint: 'https://api.example/v1',
    error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' },
    errorType: 'InsufficientQuota',
    provider: 'provider',
  };

  it('records the type, provider and body of the provider error', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async () => {
      throw refusal;
    });
    // The worker and its logs still only learn that the request failed.
    expect(JSON.stringify(frames.at(-1)?.errorMessage)).not.toContain('quota');
    const { answer, operation } = await finish(turn, frames);
    for (const error of [answer.error, operation.error]) {
      expect(error).toMatchObject({
        body: { ...refusal.error, provider: 'provider' },
        message: refusal.error.message,
        type: 'InsufficientQuota',
      });
    }
  });

  // Nothing is shortened and sent again, so the reader gets the provider's answer.
  it('keeps what the provider said about an input that is too long', async () => {
    const turn = await fixture();
    const error = {
      code: 'context_length_exceeded',
      message: "This model's maximum context length is 8000 tokens.",
    };
    const frames = await stream(turn.request, async () => {
      throw { error, errorType: 'ExceededContextWindow', provider: 'provider' };
    });
    const { answer, operation } = await finish(turn, frames, 'context_budget');
    for (const stored of [answer.error, operation.error])
      expect(stored).toEqual({
        attribution: 'user',
        body: { ...error, provider: 'provider' },
        category: 'request',
        countAsFailure: false,
        httpStatus: 400,
        isFallback: false,
        message: error.message,
        numericId: 4002,
        retryable: false,
        severity: 'info',
        type: 'ExceededContextWindow',
      });
  });

  it('names an empty completion the way the previous engine does', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async (callback) => {
      await callback.onCompletion?.({ finishReason: 'stop', text: '' });
    });
    const { operation } = await finish(turn, frames);
    expect(operation.error).toMatchObject({ type: 'ModelEmptyCompletion' });
  });

  it('names a refusal without an answer the way the previous engine does', async () => {
    const turn = await fixture();
    const frames = await stream(turn.request, async (callback) => {
      await callback.onCompletion?.({ finishReason: 'content_filter', text: '' });
    });
    const { operation } = await finish(turn, frames);
    expect(operation.error).toMatchObject({ type: 'ModelRefusal' });
  });
});
