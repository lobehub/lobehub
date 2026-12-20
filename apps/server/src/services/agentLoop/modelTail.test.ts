import { create } from '@bufbuild/protobuf';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { streamModel } from './modelAdapter';
import type { TurnStore } from './turnStore';

const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<Response>>(),
);
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));
vi.mock('./modelInput', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Keep the separate prefix TTL timer out of the deadline assertions.
  rememberPrefix: vi.fn(),
}));

const db = {} as LobeChatDatabase;
const store = {
  dispatch: vi.fn(async () => ({
    agentId: 'agent',
    plan: request.plan,
    operationId: 'turn',
    topicId: 'topic',
    userId: 'user',
  })),
} as unknown as TurnStore;
const request = create(StreamModelRequestSchema, {
  attemptId: 'original',
  epoch: 1n,
  messages: [{ role: 'user', content: 'question' }],
  model: 'model',
  provider: 'provider',
  turnId: 'turn',
  planDigest: 'digest',
  plan: {
    route: { capabilities: ['text', 'tools'], model: 'model', provider: 'provider' },
    tools: [{ name: 'lookup', version: 1n, schemaJson: '{"type":"object"}' }],
  },
});

beforeEach(() => {
  chat.mockReset();
  vi.useFakeTimers({ toFake: ['clearTimeout', 'setTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('bounded provider response tail', () => {
  it.each(['timeout', 'stuck-response', 'cancel', 'stuck-cancel', 'patched', 'missing-tool'])(
    'waits for final tool assembly and usage: %s',
    async (mode) => {
      const stop = new AbortController();
      const cancel = vi.fn();
      let replyController!: ReadableStreamDefaultController<Uint8Array>;
      const reply = new ReadableStream<Uint8Array>({
        cancel,
        start(controller) {
          replyController = controller;
        },
      });
      const ready = Promise.withResolvers<ChatMethodOptions>();
      chat.mockImplementation(async (_, options) => {
        const { callback } = options;
        await callback?.onThinking?.('first\nsecond');
        ready.resolve(options);
        if (mode.startsWith('stuck')) return new Promise<Response>(() => {});
        return new Response(reply);
      });
      const result = Array.fromAsync(streamModel(db, store, request, stop.signal));
      const { callback, signal } = await ready.promise;
      // Long reasoning without a terminal reason has no short deadline.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(signal?.aborted).toBe(false);
      expect(callback?.onFinishReason).toBeTypeOf('function');
      await callback?.onFinishReason?.('tool_calls');
      await vi.advanceTimersByTimeAsync(4500);
      expect(signal?.aborted).toBe(false);
      await callback?.onUsage?.({ inputCachedTokens: 0, totalInputTokens: 19 });
      // Duplicated stop chunks must not indefinitely extend the deadline.
      await callback?.onFinishReason?.('stop');
      const partial = {
        id: 'call',
        type: 'function' as const,
        function: { name: 'lookup', arguments: '{"n":' },
      };
      if (mode === 'missing-tool') partial.function.arguments = '{"n":1}';
      await callback?.onToolsCalling?.({ chunk: [], toolsCalling: [partial] });
      if (mode === 'missing-tool') {
        await callback?.onCompletion?.({ text: 'reply', finishReason: 'stop', toolsCalling: [] });
        replyController.close();
      } else if (mode === 'patched') {
        const done = { ...partial, function: { name: 'lookup', arguments: '{"n":1}' } };
        await callback?.onCompletion?.({
          text: '',
          finishReason: 'tool_calls',
          toolsCalling: [done],
          usage: { totalOutputTokens: 3 },
        });
        await vi.advanceTimersByTimeAsync(6000);
        expect(signal?.aborted).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
        // Runtime final hooks can legitimately outlive the provider's EOF.
        replyController.close();
      } else if (mode.endsWith('cancel')) {
        stop.abort();
        await vi.advanceTimersByTimeAsync(1);
        expect(vi.getTimerCount()).toBe(0);
      } else {
        await vi.advanceTimersByTimeAsync(501);
        expect(signal?.aborted).toBe(true);
      }
      const frames = await result;
      expect(chat).toHaveBeenCalledTimes(1);
      expect(frames[0].reasoningDelta).toBe('first\nsecond');
      expect(vi.getTimerCount()).toBe(0);
      if (mode.endsWith('cancel')) {
        expect(frames).toHaveLength(1);
        if (mode === 'cancel') expect(cancel).toHaveBeenCalledTimes(1);
        return;
      }
      const final = frames.at(-1)!;
      expect(final.usage).toMatchObject({ inputTokens: 19n, cacheRead: 0n });
      if (mode === 'patched') {
        expect(final.finishReason).toBe('tool_calls');
        expect(final.toolCalls).toMatchObject([{ id: 'call', argumentsJson: '{"n":1}' }]);
        expect(final.usage?.outputTokens).toEqual(3n);
        return;
      }
      expect(final.finishReason).toBe('error');
      expect(final.evidence?.disposition).toBe('unknown');
      expect(final.evidence?.errorClass).toBe(
        mode === 'missing-tool' ? 'provider_stream_unconfirmed' : 'model_tail_timeout',
      );
      expect(final.toolCalls).toEqual([]);
      if (mode === 'timeout') expect(cancel).toHaveBeenCalledTimes(1);
    },
  );
});
