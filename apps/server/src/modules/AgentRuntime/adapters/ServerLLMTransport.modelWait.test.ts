// @vitest-environment node
import type { LLMAttemptInput } from '@lobechat/agent-runtime';
import { ModelRuntime } from '@lobechat/model-runtime';
import type { ModelWait, ModelWaitChange } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import type { RuntimeExecutorContext } from '../context';
import { resolveLlmExecutionSite } from '../llmRelay/resolveLlmExecutionSite';
import { ServerLLMTransport } from './ServerLLMTransport';

const stored = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@/server/services/redis', () => ({
  redisService: {
    modelWait: {
      clear: vi.fn(async (id: string) => void stored.delete(id)),
      set: vi.fn(async (id: string, wait: unknown) => void stored.set(id, wait)),
    },
  },
}));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(async () => undefined),
  resolveServerModel: vi.fn(async (model: string, provider: string) => ({ model, provider })),
}));
vi.mock('../llmRelay/resolveLlmExecutionSite', () => ({
  resolveLlmExecutionSite: vi.fn(async () => ({ site: 'server' })),
}));

const attempt = (provider: string, number = 1) =>
  ({
    assistantMessageId: 'msg-1',
    attempt: number,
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

/** A provider that is told what to send, and when. */
const createProvider = () => {
  let send!: (text: string) => Promise<void>;
  let comment!: () => void;
  let end!: () => void;
  let call!: (name: string, data: unknown) => Promise<void>;
  let requestTimeout: number | undefined;
  const chat = async (_payload: unknown, options: any) => {
    requestTimeout = options.requestTimeout;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        comment = () => options.onProviderEvent?.();
        send = async (text) => {
          comment();
          await options.callback?.onText?.(text);
          controller.enqueue(new TextEncoder().encode(text));
        };
        call = async (name, data) => {
          comment();
          await options.callback?.[name]?.(data);
        };
        end = () => controller.close();
        options.signal?.addEventListener('abort', () => controller.error(options.signal.reason));
      },
    });
    return new Response(body);
  };
  return {
    /** Has the runtime report what arrived. */
    call: (name: string, data: unknown) => call(name, data),
    chat,
    comment: () => comment(),
    end: () => end(),
    requestTimeout: () => requestTimeout,
    send: (text: string) => send(text),
  };
};

const setup = (abortSignal?: AbortSignal) => {
  const provider = createProvider();
  const publishStreamEvent = vi.fn<(id: string, event: any) => Promise<string>>(async () => '1-0');
  vi.mocked(initModelRuntimeFromDB).mockImplementation(
    async () => new ModelRuntime({ chat: provider.chat }),
  );
  const transport = new ServerLLMTransport({
    abortSignal,
    messageModel: { update: vi.fn() },
    operationId: 'op-1',
    serverDB: {},
    stepIndex: 3,
    streamManager: { publishStreamChunk: vi.fn(), publishStreamEvent },
    toolExecutionService: {},
    userId: 'user-1',
  } as unknown as RuntimeExecutorContext);
  const told = (): ModelWaitChange[] =>
    publishStreamEvent.mock.calls.map(([id, event]) => {
      expect(id).toBe('op-1');
      expect(event).toMatchObject({
        data: { phase: 'model_wait' },
        stepIndex: 3,
        type: 'step_complete',
      });
      return event.data.modelWait;
    });
  return { provider, publishStreamEvent, told, transport };
};

const states = (changes: ModelWaitChange[]) => changes.map(({ state }) => state);
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);

describe('ServerLLMTransport tells people about a slow model', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stored.clear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The platform's own channels are never stopped for it, but people are told just the same.
  it.each(['nvidia', 'lobehub'])('says so and takes it back for %s', async (name) => {
    const { provider, told, transport } = setup();
    const run = transport.runAttempt(attempt(name));

    await wait(119);
    expect(told()).toEqual([]);
    await wait(2);
    expect(told()).toEqual([
      {
        at: expect.any(Number),
        elapsedMs: 120_000,
        llmCallId: expect.stringContaining('op-1:3:'),
        since: expect.any(Number),
        state: 'first_chunk',
      },
    ]);
    expect(stored.get('op-1')).toEqual(told()[0]);

    await provider.send('a'.repeat(1000));
    await wait(1);
    expect(states(told())).toEqual(['first_chunk', 'resumed']);
    expect(stored.has('op-1')).toBe(false);

    await wait(125);
    expect(states(told())).toEqual(['first_chunk', 'resumed', 'stream_idle']);
    provider.end();
    await wait(1);
    expect(await run).toMatchObject({ ok: true });
    expect(states(told())).toEqual(['first_chunk', 'resumed', 'stream_idle', 'ended']);
    expect(stored.has('op-1')).toBe(false);
    expect(new Set(told().map(({ llmCallId }) => llmCallId)).size).toBe(1);
  });

  it('leaves the limits of a platform connection as they are', async () => {
    const { provider, transport } = setup();
    const run = transport.runAttempt(attempt('lobehub'));
    await wait(1);
    expect(provider.requestTimeout()).toBeUndefined();
    await provider.send('Hello');
    provider.end();
    await wait(1);
    await run;
  });

  // They keep the request alive, but whoever waits still has no answer.
  it.each(['nvidia', 'lobehub'])('says so while only comments come from %s', async (name) => {
    const { provider, told, transport } = setup();
    const run = transport.runAttempt(attempt(name));
    const comments = async (seconds: number) => {
      for (let i = 0; i < seconds; i += 10) {
        await wait(10);
        provider.comment();
      }
    };
    await comments(110);
    expect(told()).toEqual([]);
    // Far beyond the time after which a silent provider is stopped.
    await comments(700);
    expect(states(told())).toEqual(['first_chunk']);

    await provider.send('a'.repeat(1000));
    await comments(110);
    expect(states(told())).toEqual(['first_chunk', 'resumed']);
    await comments(20);
    expect(states(told())).toEqual(['first_chunk', 'resumed', 'stream_idle']);
    provider.end();
    await wait(1);
    expect(await run).toMatchObject({ ok: true });
  });

  it.each([
    ['onText', 'Hello', true],
    ['onText', '', false],
    ['onThinking', 'Hm', true],
    ['onThinking', '', false],
    ['onContentPart', { content: 'Hello', partType: 'text' }, true],
    ['onReasoningPart', { content: 'Hm', partType: 'text' }, true],
    ['onBase64Image', { image: { data: 'data:image/png;base64,AA==', id: '1' }, images: [] }, true],
    // A call shows as soon as it has a name.
    [
      'onToolsCalling',
      {
        chunk: [],
        toolsCalling: [
          { function: { arguments: '', name: 'search' }, id: 'call-1', type: 'function' },
        ],
      },
      true,
    ],
    ['onToolsCalling', { chunk: [], toolsCalling: [] }, false],
    ['onGrounding', { citations: [] }, false],
  ])('takes the notice back for output only: %s %j', async (callback, data, isOutput) => {
    const { provider, told, transport } = setup();
    const run = transport.runAttempt(attempt('nvidia'));
    await wait(121);
    await provider.call(callback, data);
    await wait(1);
    expect(states(told())).toEqual(isOutput ? ['first_chunk', 'resumed'] : ['first_chunk']);
    provider.end();
    await wait(1);
    await run;
  });

  it('keeps the notice until the request is stopped, and then takes it back', async () => {
    const { told, transport } = setup();
    const run = transport.runAttempt(attempt('nvidia'));
    await wait(599);
    // Once for each change, however long it lasts.
    expect(states(told())).toEqual(['first_chunk']);
    expect((stored.get('op-1') as ModelWait).state).toBe('first_chunk');
    await wait(2);
    expect(await run).toMatchObject({ error: { error: { stage: 'first_chunk' } }, ok: false });
    expect(states(told())).toEqual(['first_chunk', 'ended']);
    expect(stored.has('op-1')).toBe(false);
  });

  it('takes the notice back when the user stops', async () => {
    const stop = new AbortController();
    const { told, transport } = setup(stop.signal);
    const run = transport.runAttempt(attempt('lobehub'));
    await wait(130);
    stop.abort(new Error('stopped'));
    await wait(1);
    expect(await run).toMatchObject({ ok: false });
    expect(states(told())).toEqual(['first_chunk', 'ended']);
  });

  it('names every attempt, so that late news of one says nothing about the next', async () => {
    const { provider, told, transport } = setup();
    for (const number of [1, 2]) {
      const run = transport.runAttempt(attempt('nvidia', number));
      await wait(121);
      provider.end();
      await wait(1);
      await run;
    }
    const names = told().map(({ llmCallId }) => llmCallId);
    expect(names[0]).toBe(names[1]);
    expect(names[2]).toBe(names[3]);
    expect(names[0]).not.toBe(names[2]);
  });

  it('answers all the same when nobody can be told', async () => {
    const { provider, publishStreamEvent, transport } = setup();
    publishStreamEvent.mockRejectedValue(new Error('no Redis'));
    const run = transport.runAttempt(attempt('nvidia'));
    await wait(130);
    await provider.send('Hello');
    provider.end();
    await wait(1);
    expect(await run).toMatchObject({ ok: true, output: { content: 'Hello' } });
  });

  it.each([
    ['onText', 'Hm', 'HmSummary'],
    ['onThinking', 'Hm', 'Summary'],
    ['onContentPart', { content: 'Hm', partType: 'text' }, 'HmSummary'],
  ])('covers a summary that goes on with %s', async (callback, data, content) => {
    const { provider, told, transport } = setup();
    const run = transport.stream({
      messages: [{ content: 'Sum up', role: 'user' }],
      model: 'some-model',
      provider: 'lobehub',
    } as never);
    await wait(60);
    provider.comment();
    await wait(61);
    expect(states(told())).toEqual(['first_chunk']);
    await provider.call(callback, data);
    await wait(1);
    expect(states(told())).toEqual(['first_chunk', 'resumed']);
    await provider.send('Summary');
    provider.end();
    await wait(1);
    expect(await run).toMatchObject({ content });
    expect(states(told())).toEqual(['first_chunk', 'resumed']);
  });

  // Its limits are its own, and nobody is told anything about it.
  it.each(['an answer', 'a summary'])('says nothing of %s by a model on a device', async (what) => {
    vi.mocked(resolveLlmExecutionSite).mockResolvedValue({ site: 'client' } as never);
    const { provider, told, transport } = setup();
    vi.spyOn(transport as any, 'createRelayRuntime').mockReturnValue({
      chat: provider.chat,
      result: {},
    });
    const run =
      what === 'an answer'
        ? transport.runAttempt(attempt('ollama'))
        : transport.stream({
            messages: [{ content: 'Sum up', role: 'user' }],
            model: 'some-model',
            provider: 'ollama',
          } as never);
    await wait(130);
    await provider.send('Hello');
    await wait(400);
    provider.end();
    await wait(1);
    await run;
    expect(told()).toEqual([]);
    expect(stored.size).toBe(0);
    vi.mocked(resolveLlmExecutionSite).mockResolvedValue({ site: 'server' } as never);
  });
});
