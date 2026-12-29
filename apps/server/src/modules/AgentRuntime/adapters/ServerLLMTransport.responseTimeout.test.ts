// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { LLMAttemptInput } from '@lobechat/agent-runtime';
import { type LobeRuntimeAI, ModelRuntime } from '@lobechat/model-runtime';
import { providerRuntimeMap } from '@lobechat/model-runtime/runtimeMap';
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

/** With the real provider SDK, which keeps some events of the provider to itself. */
describe('ServerLLMTransport with a provider that sends no output', () => {
  const PING = 'event: ping\ndata: {"type":"ping"}\n\n';
  const COMMENT = ': keep-alive\n\n';
  const frame = (event: { type: string }) =>
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  const BEGIN = frame({
    message: { content: [], id: 'msg', model: 'claude', role: 'assistant', usage: {} },
    type: 'message_start',
  } as any);
  const ANSWER = [
    { content_block: { text: '', type: 'text' }, index: 0, type: 'content_block_start' },
    { delta: { text: 'Hello', type: 'text_delta' }, index: 0, type: 'content_block_delta' },
    { index: 0, type: 'content_block_stop' },
    { delta: { stop_reason: 'end_turn' }, type: 'message_delta', usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
    .map(frame)
    .join('');

  let server: Server | undefined;

  /** Sends `filler` for about 1.2 seconds, at least four times the limit, before the answer. */
  const serve = async (filler: string, begin = BEGIN) => {
    const answer = async (response: ServerResponse) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(begin);
      for (let index = 0; index < 24 && !response.destroyed; index++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        response.write(filler);
      }
      response.end((begin ? '' : BEGIN) + ANSWER);
    };
    server = createServer((request, response) => {
      request.resume().on('end', () => void answer(response));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const runtimes: Record<string, (baseURL: string) => LobeRuntimeAI> = {
    anthropic: (baseURL) => new providerRuntimeMap.anthropic({ apiKey: 'test', baseURL }),
    githubcopilot: (baseURL) =>
      Object.assign(
        new providerRuntimeMap.githubcopilot({
          bearerToken: 'test',
          bearerTokenExpiresAt: Date.now() + 1e7,
        }),
        { baseURL },
      ),
  };

  beforeEach(() => {
    vi.stubEnv('MODEL_FIRST_CHUNK_TIMEOUT', '300');
    vi.stubEnv('MODEL_STREAM_IDLE_TIMEOUT', '300');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
  });

  const start = async (provider: string, baseURL: string) => {
    const { transport } = createTransport(() => {
      throw new Error('not used');
    });
    vi.mocked(initModelRuntimeFromDB).mockImplementation(
      async () => new ModelRuntime(runtimes[provider](baseURL)),
    );
    return transport;
  };
  const claude = (provider: string) =>
    ({ ...attempt(provider), model: 'claude-sonnet-4-5' }) as LLMAttemptInput;

  describe.each(Object.keys(runtimes))('%s', (provider) => {
    it('waits as long as pings arrive', async () => {
      const transport = await start(provider, await serve(PING));

      expect(await transport.runAttempt(claude(provider))).toMatchObject({
        ok: true,
        output: { content: 'Hello' },
      });
    });

    it('stops when only comments arrive', async () => {
      const transport = await start(provider, await serve(COMMENT));

      expect(await transport.runAttempt(claude(provider))).toMatchObject({
        error: { error: { stage: 'stream_idle' }, errorType: 'ProviderResponseTimeout' },
        ok: false,
      });
    });
  });

  it('takes a ping for the beginning of an answer', async () => {
    const transport = await start('anthropic', await serve(PING, ''));

    expect(await transport.runAttempt(claude('anthropic'))).toMatchObject({ ok: true });
  });

  it('does not count a ping as output', async () => {
    vi.stubEnv('MODEL_SLOW_RESPONSE_TIMEOUT', '600');
    const transport = await start('anthropic', await serve(PING));

    expect(await transport.runAttempt(claude('anthropic'))).toMatchObject({
      error: { error: { stage: 'too_slow' }, errorType: 'ProviderResponseTimeout' },
      ok: false,
    });
  });

  it('waits for a summary as long as pings arrive', async () => {
    const transport = await start('anthropic', await serve(PING));

    expect(
      await transport.stream({
        messages: [{ content: 'Question', role: 'user' }],
        model: 'claude-sonnet-4-5',
        provider: 'anthropic',
      } as any),
    ).toMatchObject({ content: 'Hello' });
  });
});
