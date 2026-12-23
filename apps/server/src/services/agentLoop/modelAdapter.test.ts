import './runtime.testHelper';

import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import type { ChatMethodOptions, ChatStreamPayload } from '@lobechat/model-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import {
  AcquireRequestSchema,
  AcquireResponseSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { streamModel } from './modelAdapter';
import { createLoopHandlers } from './rpc';
import { PlanChanged } from './sources';
import { TurnStore } from './turnStore';

const chat = vi.hoisted(() =>
  vi.fn<(payload: ChatStreamPayload, options: ChatMethodOptions) => Promise<void>>(),
);
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(async () => ({ chat })),
  resolveProviderResponseApiMode: vi.fn(async () => 'chatCompletion'),
}));
vi.mock('@lobechat/model-runtime', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  consumeStreamUntilDone: vi.fn(),
}));
vi.mock('@/database/core/db-adaptor', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getServerDB: vi.fn(),
}));

const db = {} as LobeChatDatabase;
const input = create(StreamModelRequestSchema, {
  attemptId: 'attempt-claim',
  epoch: 1n,
  messages: [{ role: 'user', content: 'question' }],
  model: 'model',
  provider: 'provider',
  systemRole: 'system',
  turnId: 'turn',
});
const owner = { agentId: 'agent', operationId: 'turn', topicId: 'topic', userId: 'user' };
const store = { dispatch: vi.fn(async () => owner) } as unknown as TurnStore;

beforeEach(() => {
  vi.clearAllMocks();
  chat.mockReset();
});

describe('provider stream bridge', () => {
  it.each([
    { configured: undefined, native: undefined, expected: '' },
    { configured: 'responses', native: undefined, expected: 'responses' },
    { configured: 'chatCompletion', native: 'responses', expected: 'responses' },
  ] as const)(
    'records protocol $expected with configured $configured and observed $native',
    async ({ configured, expected, native }) => {
      vi.mocked(resolveProviderResponseApiMode).mockResolvedValueOnce(configured);
      chat.mockImplementation(async (_request, { callback, diagnostics }) => {
        if (native && diagnostics) {
          diagnostics.providerRequest = { apiMode: native, payload: {}, sentAt: 123 };
        }
        await callback?.onCompletion?.({ text: 'answer', finishReason: 'stop' });
      });
      const frames = await Array.fromAsync(
        streamModel(db, store, input, new AbortController().signal),
      );
      expect(chat.mock.calls[0][0].apiMode).toBe(configured);
      expect(frames.at(-1)?.evidence).toMatchObject({
        dispatchedAtMs: native ? 123n : 0n,
        protocol: expected,
      });
    },
  );

  it.each(['azure', 'spark', 'volcengine', 'openai'])(
    'keeps deployment mapping scoped to %s',
    async (provider) => {
      chat.mockImplementation(async (_request, { callback }) => {
        await callback?.onCompletion?.({ text: 'answer', finishReason: 'stop' });
      });
      const mapped = {
        dispatch: vi.fn(async () => ({ ...owner, modelDeployment: 'private-alias' })),
      } as unknown as TurnStore;
      await Array.fromAsync(
        streamModel(db, mapped, { ...input, provider }, new AbortController().signal),
      );
      expect(chat).toHaveBeenCalledOnce();
      const payload = chat.mock.calls[0][0];
      expect(payload.model).toBe('model');
      if (provider === 'openai') expect(payload).not.toHaveProperty('deploymentName');
      else expect(payload.deploymentName).toBe('private-alias');
    },
  );

  it('charges the root agent when the delegated model runs for a different agent', async () => {
    chat.mockImplementation(async (_, { callback }) => {
      await callback?.onCompletion?.({ text: 'answer', finishReason: 'stop' });
    });
    const child = {
      dispatch: vi.fn(async () => ({ ...owner, billingAgentId: 'root' })),
    } as unknown as TurnStore;
    await Array.fromAsync(streamModel(db, child, input, new AbortController().signal));
    expect(chat.mock.calls[0][1].metadata).toMatchObject({
      billingAgentId: 'root',
      operationId: 'turn',
    });
  });

  it('reuses the scoped runtime and emits exactly one ordered terminal usage frame', async () => {
    chat.mockImplementation(async (_request, { callback }) => {
      await callback?.onThinking?.('thought');
      await callback?.onText?.('text');
      await callback?.onCompletion?.({
        text: 'text',
        usage: { totalInputTokens: 0, totalOutputTokens: 2, totalTokens: 2 },
        finishReason: 'stop',
      });
    });
    const frames = await Array.fromAsync(
      streamModel(db, store, input, new AbortController().signal),
    );
    expect(initModelRuntimeFromDB).toHaveBeenCalledWith(
      db,
      'user',
      'provider',
      undefined,
      undefined,
      { maxRetries: 0 },
    );
    expect(chat).toHaveBeenCalledWith(
      expect.objectContaining({
        apiMode: 'chatCompletion',
        messages: [
          { role: 'system', content: 'system' },
          { role: 'user', content: 'question' },
        ],
        model: 'model',
        stream: true,
      }),
      expect.objectContaining({
        metadata: {
          billingAgentId: 'agent',
          operationId: 'turn',
          topicId: 'topic',
          trigger: 'chat',
        },
        user: 'user',
      }),
    );
    expect(frames).toMatchObject([
      { seq: 1n, reasoningDelta: 'thought', complete: false },
      { seq: 2n, textDelta: 'text', complete: false },
      {
        seq: 3n,
        complete: true,
        finishReason: 'stop',
        usage: { inputTokens: 0n, outputTokens: 2n, totalTokens: 2n },
      },
    ]);
    expect(frames.every((frame) => frame.attemptId === 'attempt-claim')).toBe(true);
  });

  it('reports source drift before dispatch and never repairs a lost authorization', async () => {
    vi.mocked(store.dispatch).mockRejectedValueOnce(new PlanChanged());
    const frames = await Array.fromAsync(
      streamModel(db, store, input, new AbortController().signal),
    );
    expect(frames).toMatchObject([
      {
        seq: 1n,
        complete: true,
        finishReason: 'error',
        evidence: { errorClass: 'plan_changed', disposition: 'not_sent' },
      },
    ]);
    vi.mocked(store.dispatch).mockRejectedValueOnce(new Error('unauthorized'));
    await expect(
      Array.fromAsync(streamModel(db, store, input, new AbortController().signal)),
    ).rejects.toThrow('unauthorized');
    expect(initModelRuntimeFromDB).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it('does not expose a provider exception or issue a second call', async () => {
    chat.mockRejectedValueOnce(new Error('secret provider context'));
    const frames = await Array.fromAsync(
      streamModel(db, store, input, new AbortController().signal),
    );
    expect(frames).toMatchObject([
      { seq: 1n, complete: true, errorMessage: 'Model request failed', finishReason: 'error' },
    ]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it.each([
    { completion: { finishReason: 'network_error' }, errorClass: 'network_empty' },
    { completion: { finishReason: 'stop' }, errorClass: 'empty' },
    {
      completion: { finishReason: 'network_error', usage: { cost: 0.1 } },
      errorClass: 'empty',
    },
    {
      completion: { finishReason: 'refusal', reasoning: { content: 'thought' } },
      errorClass: 'empty',
    },
    { completion: { finishReason: 'stop', text: ' \n' }, errorClass: 'empty' },
  ])('names an empty reply $completion as $errorClass', async ({ completion, errorClass }) => {
    chat.mockImplementation(async (_request, { callback }) => {
      await callback?.onCompletion?.({ text: '', ...completion });
    });
    const frames = await Array.fromAsync(
      streamModel(db, store, input, new AbortController().signal),
    );
    expect(frames.at(-1)?.evidence).toMatchObject({ disposition: 'unknown', errorClass });
  });

  it.each([
    {
      name: 'only thinking',
      completion: { finishReason: 'length', reasoning: { content: 'thought' } },
    },
    {
      name: 'only search results',
      completion: { finishReason: 'stop', usage: { totalOutputTokens: 12 } },
      grounding: { citations: [{ title: 'Result', url: 'https://example.com' }] },
    },
  ])('accepts an answer with $name', async ({ completion, grounding }) => {
    chat.mockImplementation(async (_request, { callback }) => {
      if (grounding) await callback?.onGrounding?.(grounding);
      await callback?.onCompletion?.({ text: '', ...completion });
    });
    const frames = await Array.fromAsync(
      streamModel(db, store, input, new AbortController().signal),
    );
    expect(frames.at(-1)).toMatchObject({
      complete: true,
      errorMessage: '',
      finishReason: completion.finishReason,
      evidence: { disposition: 'sent', errorClass: '' },
    });
  });

  it('aborts the scoped provider when a consumer disconnects', async () => {
    chat.mockImplementation(async (_request, { callback, signal }) => {
      await callback?.onText?.('first');
      if (!signal?.aborted)
        await new Promise<void>((resolve) =>
          signal?.addEventListener('abort', () => resolve(), { once: true }),
        );
    });
    const stream = streamModel(db, store, input, new AbortController().signal);
    expect((await stream.next()).value).toMatchObject({ textDelta: 'first' });
    await stream.return();
    expect(chat.mock.calls[0][1].signal?.aborted).toBe(true);
  });
});

describe('binary Connect transport', () => {
  it('uses the generated service path and hides infrastructure errors', async () => {
    const handlers = createLoopHandlers(db, {} as LoopDeployment);
    const path = '/lobehub.loop.v1.LeaseService/Acquire';
    const request = () =>
      new Request('http://localhost' + path, {
        body: Buffer.from(
          toBinary(AcquireRequestSchema, create(AcquireRequestSchema, { turnId: 'turn' })),
        ),
        headers: { 'Content-Type': 'application/proto', 'Connect-Protocol-Version': '1' },
        method: 'POST',
      });
    const method = handlers.get(path)!;
    const acquire = vi
      .spyOn(TurnStore.prototype, 'acquire')
      .mockResolvedValueOnce(create(AcquireResponseSchema, { turnId: 'turn', settled: true }))
      .mockRejectedValueOnce(new Error('billing secret'));
    try {
      const response = await method(request());
      expect(response.status).toBe(200);
      expect(
        fromBinary(AcquireResponseSchema, new Uint8Array(await response.arrayBuffer())),
      ).toMatchObject({ turnId: 'turn', settled: true });
      const failed = await method(request());
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({
        code: 'unavailable',
        message: 'Agent service unavailable',
      });
    } finally {
      acquire.mockRestore();
    }
  });
});
