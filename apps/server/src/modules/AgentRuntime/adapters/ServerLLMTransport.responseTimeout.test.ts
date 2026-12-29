// @vitest-environment node
import type { LLMAttemptInput } from '@lobechat/agent-runtime';
import { ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import type { RuntimeExecutorContext } from '../context';
import { ServerLLMTransport } from './ServerLLMTransport';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
  resolveServerModel: vi.fn(async (model: string, provider: string) => ({ model, provider })),
}));
vi.mock('../llmRelay/resolveLlmExecutionSite', () => ({
  resolveLlmExecutionSite: vi.fn(async () => ({ site: 'server' })),
}));

const attempt = (provider: string) =>
  ({
    assistantMessageId: 'msg-1',
    attempt: 1,
    context: {
      messages: [{ content: 'Question', role: 'user' }],
      modelParameters: {},
      replayAssistantReasoning: false,
      resolvedTools: {
        enabledToolIds: [],
        executorMap: {},
        manifestMap: {},
        promptManifestMap: {},
        sourceMap: {},
        tools: [],
      },
    },
    events: [],
    maxAttempts: 6,
    model: 'some-model',
    provider,
    state: {},
  }) as unknown as LLMAttemptInput;

const createTransport = (chat: (payload: any, options: any) => Promise<Response>) => {
  const update = vi.fn().mockResolvedValue(undefined);
  vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
  const transport = new ServerLLMTransport({
    messageModel: { update },
    operationId: 'op-1',
    serverDB: {},
    stepIndex: 0,
    streamManager: { publishStreamChunk: vi.fn(), publishStreamEvent: vi.fn() },
    toolExecutionService: {},
    userId: 'user-1',
  } as unknown as RuntimeExecutorContext);
  return { transport, update };
};

/** Starts an answer when `text` is given, and then hangs until it is aborted. */
const hang = (text?: string) => async (_payload: any, options: any) => {
  if (text) await options.callback?.onText?.(text);
  return new Response(
    new ReadableStream({
      start(controller) {
        if (text) controller.enqueue(new TextEncoder().encode(text));
        options.signal?.addEventListener('abort', () => controller.error(options.signal.reason));
      },
    }),
  );
};

describe('ServerLLMTransport with a silent provider', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps what a stream had sent before it fell silent, and does not retry', async () => {
    const { transport, update } = createTransport(hang('Partial answer'));

    const run = transport.runAttempt(attempt('nvidia'));
    await vi.advanceTimersByTimeAsync(180_100);
    const execution = await run;

    expect(execution).toMatchObject({
      error: { error: { stage: 'stream_idle' }, errorType: 'ProviderResponseTimeout' },
      ok: false,
    });
    expect(update).toHaveBeenCalledWith('msg-1', {
      content: 'Partial answer',
      metadata: { interruptedMidStream: true },
    });
    expect(transport.retryPolicy.classifyError((execution as { error: unknown }).error).kind).toBe(
      'stop',
    );
  });

  it('leaves the channels of the platform to their router', async () => {
    const { transport } = createTransport(hang());
    let settled = false;

    void transport.runAttempt(attempt('lobehub')).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(900_000);

    expect(settled).toBe(false);
  });

  it('stops a silent request for a summary too', async () => {
    const { transport } = createTransport(hang());

    const run = transport
      .stream({ messages: [], model: 'some-model', provider: 'nvidia' } as any)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(180_100);

    expect(await run).toMatchObject({ errorType: 'ProviderResponseTimeout' });
  });

  it('gives a summary the longer limit when the runtime turned streaming off', async () => {
    const { transport } = createTransport(async (payload, options) => {
      options.diagnostics.providerRequest = { payload: { ...payload, stream: false } };
      return hang()(payload, options);
    });
    let settled = false;

    const run = transport
      .stream({ messages: [], model: 'some-model', provider: 'nvidia' } as any)
      .catch((error: unknown) => error)
      .finally(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(599_000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1100);
    expect(await run).toMatchObject({ error: { stage: 'too_slow' } });
  });
});
