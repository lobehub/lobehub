import { create } from '@bufbuild/protobuf';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';

import { streamModel } from './modelAdapter';
import { modelPerformance } from './modelOutput';
import type { TurnStore } from './turnStore';

const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
}));
vi.mock('@lobechat/model-runtime', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  consumeStreamUntilDone: vi.fn(),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));

const db = {} as LobeChatDatabase;
const request = create(StreamModelRequestSchema, {
  attemptId: 'response-a',
  turnId: 'operation',
  epoch: 1n,
  messages: [{ role: 'user', content: 'Question' }],
  model: 'claude-sonnet-4-6',
  provider: 'anthropic',
  systemRole: 'Rules',
});
const store = {
  dispatch: async () => ({
    agentId: 'agent',
    operationId: 'operation',
    topicId: 'topic',
    userId: 'owner',
  }),
} as unknown as TurnStore;
const stream = () => Array.fromAsync(streamModel(db, store, request, new AbortController().signal));

beforeEach(() => {
  vi.restoreAllMocks();
  chat.mockReset();
});

describe('adopted response metadata', () => {
  it('uses the legacy metadata shape and keeps diagnostics and provider charges private', async () => {
    const grounding = {
      citations: [{ url: 'https://search.example.test/', title: 'Result' }],
      searchQueries: ['question'],
    };
    const usage = {
      totalInputTokens: 8,
      inputCachedTokens: 4,
      totalOutputTokens: 2,
      totalTokens: 10,
    };
    chat.mockImplementation(async (_, { callback }) => {
      await callback?.onText?.('confirmed');
      await callback?.onGrounding?.(grounding);
      await callback?.onCompletion?.({
        text: 'confirmed',
        finishReason: 'end_turn',
        usage,
        speed: { ttft: 18, latency: 28, duration: 10, tps: 42 },
        pricingOptions: { lookupParams: { ttl: '1h' } },
        providerReportedCost: 123.543,
        routeAttempt: { requestId: 'hidden-request', outcome: 'completed' } as never,
      });
    });
    const frames = await stream();
    const final = frames.at(-1)!;
    expect(JSON.parse(final.metadataJson)).toMatchObject({
      ...usage,
      usage,
      finishType: 'end_turn',
      promptCache: { ttlSeconds: 3600 },
      duration: 10,
      tps: 42,
      performance: { duration: 10, tps: 42, ttft: expect.any(Number) },
    });
    expect(JSON.parse(final.contextAccountingJson)).toMatchObject({
      messageCount: 2,
      estimator: 'tokenx',
      system: expect.any(Number),
    });
    expect(JSON.parse(final.searchJson)).toEqual(grounding);
    expect(final.metadataJson).not.toMatch(/123\.543|hidden-request/);
  });
  it('retains the file IDs of mixed image callbacks without leaking their contents or signed URLs', async () => {
    const save = vi
      .spyOn(ServerBlobStore.prototype, 'persistBase64')
      .mockResolvedValueOnce({ fileId: 'file-one', key: 'key-one', url: 'signed-one' })
      .mockResolvedValueOnce({ fileId: 'file-two', key: 'key-two', url: 'signed-two' });
    chat.mockImplementation(async (_, { callback }) => {
      const image = { id: 'a', data: 'data:image/png;base64,private1' };
      await callback?.onBase64Image?.({ image, images: [image] });
      await callback?.onContentPart?.({
        partType: 'image',
        content: 'private2',
        mimeType: 'image/webp',
      });
      await callback?.onCompletion?.({ text: '', finishReason: 'stop' });
    });
    const frames = await stream();
    expect(save).toHaveBeenCalledTimes(2);
    const final = frames.at(-1)!;
    expect(final).toMatchObject({
      complete: true,
      finishReason: 'stop',
      fileIds: ['file-one', 'file-two'],
    });
    expect(JSON.parse(final.metadataJson)).toMatchObject({ isMultimodal: true });
    expect(
      JSON.stringify(frames, (_, value) => (typeof value === 'bigint' ? String(value) : value)),
    ).not.toMatch(/signed-|private[12]/);
  });
  it('marks an answer salvaged from reasoning only on a natural stop', async () => {
    chat.mockImplementation(async (_, { callback }) => {
      await callback?.onCompletion?.({
        text: '',
        finishReason: 'stop',
        reasoning: { content: 'terminal response' },
      });
    });
    const frames = await stream();
    expect(frames[0].textDelta).toBe('terminal response');
    expect(JSON.parse(frames.at(-1)!.metadataJson)).toMatchObject({
      answerSalvagedFromReasoning: true,
    });
  });
  it('retains observed timing and interruption even after a failed response', async () => {
    chat.mockImplementation(async (_, { callback }) => {
      await callback?.onText?.('partial');
      await callback?.onError?.(new Error('diagnostic'));
    });
    const frame = (await stream()).at(-1)!;
    expect(frame.finishReason).toBe('error');
    expect(JSON.parse(frame.metadataJson)).toMatchObject({
      interruptedMidStream: true,
      performance: { ttft: expect.any(Number) },
    });
  });
  it('counts the first useful chunk and excludes a late usage trailer', () => {
    expect(
      modelPerformance(
        {
          providerSentAtMs: 100,
          firstUsefulAtMs: 500,
          lastUsefulAtMs: 2500,
          usageAtMs: 3300,
        },
        10,
      ),
    ).toEqual({ ttft: 400, duration: 2000, latency: 2400 });
  });
});
