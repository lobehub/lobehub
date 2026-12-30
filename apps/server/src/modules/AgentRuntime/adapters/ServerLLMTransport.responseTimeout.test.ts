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

const createTransport = (
  chat: (payload: any, options: any) => Promise<Response>,
  abortSignal?: AbortSignal,
) => {
  const update = vi.fn().mockResolvedValue(undefined);
  vi.mocked(initModelRuntimeFromDB).mockImplementation(async () => new ModelRuntime({ chat }));
  const transport = new ServerLLMTransport({
    abortSignal,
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

/** The client refuses to send a key over plain HTTP. */
const createAzureAI = (baseURL: string): LobeRuntimeAI => {
  const runtime = new providerRuntimeMap.azureai({ apiKey: 'test', baseURL });
  const { path } = runtime.client;
  runtime.client.path = ((route: '/chat/completions') => ({
    post: (options: any) => path(route).post({ ...options, allowInsecureConnection: true }),
  })) as any;
  return runtime;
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
    await vi.advanceTimersByTimeAsync(300_100);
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
    await vi.advanceTimersByTimeAsync(1_200_000);

    expect(settled).toBe(false);
  });

  it('stops a silent request for a summary too', async () => {
    const { transport } = createTransport(hang());

    const run = transport
      .stream({ messages: [], model: 'some-model', provider: 'nvidia' } as any)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(600_100);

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
    await vi.advanceTimersByTimeAsync(899_000);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1100);
    expect(await run).toMatchObject({ error: { stage: 'too_slow' } });
  });
});

/** With the real provider SDK, which keeps some of what the provider sends to itself. */
describe('ServerLLMTransport with a provider that sends no output', () => {
  const PING = 'event: ping\ndata: {"type":"ping"}\n\n';
  const COMMENT = ': keepalive\n';
  const frame = (event: { type: string }) =>
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  const CLAUDE = {
    answer: [
      { content_block: { text: '', type: 'text' }, index: 0, type: 'content_block_start' },
      { delta: { text: 'Hello', type: 'text_delta' }, index: 0, type: 'content_block_delta' },
      { index: 0, type: 'content_block_stop' },
      { delta: { stop_reason: 'end_turn' }, type: 'message_delta', usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ]
      .map(frame)
      .join(''),
    begin: frame({
      message: { content: [], id: 'msg', model: 'claude', role: 'assistant', usage: {} },
      type: 'message_start',
    } as any),
    model: 'claude-sonnet-4-5',
  };
  const chunk = (delta: object, rest = '') =>
    `data: {"id":"c","choices":[{"index":0,"delta":${JSON.stringify(delta)}${rest}}]}\n\n`;
  const CHAT = {
    answer: `${chunk({ content: 'Hello' })}${chunk({}, ',"finish_reason":"stop"')}data: [DONE]\n\n`,
    begin: chunk({ content: '', role: 'assistant' }),
    model: 'some-model',
  };
  const RESPONSES = {
    answer: [
      { delta: 'Hello', item_id: 'i', type: 'response.output_text.delta' },
      { response: { id: 'r', status: 'completed' }, type: 'response.completed' },
    ]
      .map(frame)
      .join(''),
    begin: frame({ response: { id: 'r', status: 'in_progress' }, type: 'response.created' } as any),
    model: 'gpt-5-codex',
  };
  const gemini = (content: string) => `data: {"candidates":[{${content}}]}\n\n`;

  const copilot = (baseURL: string): LobeRuntimeAI =>
    Object.assign(
      new providerRuntimeMap.githubcopilot({
        bearerToken: 'test',
        bearerTokenExpiresAt: Date.now() + 1e7,
      }),
      { baseURL },
    );
  const openai = (baseURL: string) => new providerRuntimeMap.openai({ apiKey: 'test', baseURL });

  interface Upstream {
    answer: string;
    /** What the stream begins with. It has no output. */
    begin: string;
    create: (baseURL: string) => LobeRuntimeAI;
    model: string;
    provider: string;
  }
  const upstreams: Record<string, Upstream> = {
    'anthropic': {
      ...CLAUDE,
      create: (baseURL) => new providerRuntimeMap.anthropic({ apiKey: 'test', baseURL }),
      provider: 'anthropic',
    },
    'azureai': { ...CHAT, create: createAzureAI, provider: 'azureai' },
    'azureopenai': {
      ...CHAT,
      create: (baseURL) =>
        new providerRuntimeMap.azure({ apiKey: 'test', apiVersion: '2024-06-01', baseURL }),
      provider: 'azure',
    },
    'cloudflare': {
      answer: 'data: {"response":"Hello"}\n\ndata: [DONE]\n\n',
      begin: 'data: {"response":""}\n\n',
      create: (baseURL) =>
        new providerRuntimeMap.cloudflare({ apiKey: 'test', baseURLOrAccountID: baseURL }),
      model: 'some-model',
      provider: 'cloudflare',
    },
    'github copilot with claude': { ...CLAUDE, create: copilot, provider: 'githubcopilot' },
    'google': {
      answer:
        gemini('"content":{"role":"model","parts":[{"text":"Hello"}]}') +
        gemini('"content":{"role":"model","parts":[]},"finishReason":"STOP"'),
      begin: gemini('"content":{"role":"model","parts":[]}'),
      create: (baseURL) => new providerRuntimeMap.google({ apiKey: 'test', baseURL }),
      model: 'gemini-2.5-pro',
      provider: 'google',
    },
    'huggingface': {
      ...CHAT,
      create: (baseURL) => new providerRuntimeMap.huggingface({ apiKey: 'test', baseURL }),
      provider: 'huggingface',
    },
    'openai chat': { ...CHAT, create: openai, provider: 'openai' },
    'openai responses': { ...RESPONSES, create: openai, provider: 'openai' },
    // A provider that prepares the chunks itself.
    'zhipu': {
      ...CHAT,
      create: (baseURL) => new providerRuntimeMap.zhipu({ apiKey: 'test', baseURL }),
      provider: 'zhipu',
    },
  };

  let server: Server | undefined;
  let pending: Promise<unknown> | undefined;

  interface Sent {
    /** What comes first, when it does not come with the rest of the answer. */
    begin?: string;
    /** Its parts are sent in turn, one every 50 ms. */
    filler: string[];
    /** For how long, by default more than twice the limit. */
    parts?: number;
    /** Leaves the connection open after the filler instead of finishing the answer. */
    silent?: boolean;
  }
  const serve = async (upstream: Upstream, { begin, filler, parts = 14, silent }: Sent) => {
    const answer = async (response: ServerResponse) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.flushHeaders();
      if (begin) response.write(begin);
      for (let index = 0; index < parts && !response.destroyed; index++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        response.write(filler[index % filler.length]);
      }
      if (!silent) response.end((begin ? '' : upstream.begin) + upstream.answer);
    };
    server = createServer((request, response) => {
      request.resume().on('end', () => (pending = answer(response)));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const start = async (upstream: Upstream, sent: Sent) => {
    const baseURL = await serve(upstream, sent);
    const { transport } = createTransport(() => {
      throw new Error('not used');
    });
    vi.mocked(initModelRuntimeFromDB).mockImplementation(
      async () => new ModelRuntime(upstream.create(baseURL)),
    );
    return transport;
  };
  const call = async (upstream: Upstream, sent: Sent) =>
    (await start(upstream, sent)).runAttempt({
      ...attempt(upstream.provider),
      model: upstream.model,
    } as LLMAttemptInput);

  const answered = { ok: true, output: { content: 'Hello' } };
  const stopped = (stage: string) => ({
    error: { error: { stage }, errorType: 'ProviderResponseTimeout' },
    ok: false,
  });

  beforeEach(() => {
    vi.stubEnv('MODEL_FIRST_CHUNK_TIMEOUT', '300');
    vi.stubEnv('MODEL_STREAM_IDLE_TIMEOUT', '300');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    await pending;
    server = undefined;
  });

  describe.each(Object.entries(upstreams))('%s', (_, upstream) => {
    it('waits before the answer as long as comments arrive', async () => {
      expect(await call(upstream, { filler: [COMMENT] })).toMatchObject(answered);
    });

    it('waits in the middle of the answer as long as comments arrive', async () => {
      expect(
        await call(upstream, { begin: upstream.begin, filler: [`${COMMENT}\n`] }),
      ).toMatchObject(answered);
    });

    it('knows a comment that comes in two parts', async () => {
      expect(await call(upstream, { filler: [': keep', 'alive\n'] })).toMatchObject(answered);
    });

    it('stops when the comments stop', async () => {
      expect(await call(upstream, { filler: [COMMENT], silent: true })).toMatchObject(
        stopped('stream_idle'),
      );
    });

    it('does not count comments as output', async () => {
      vi.stubEnv('MODEL_SLOW_RESPONSE_TIMEOUT', '500');

      expect(await call(upstream, { filler: [COMMENT] })).toMatchObject(stopped('too_slow'));
    });
  });

  it.each(['anthropic', 'github copilot with claude'])('%s waits for pings', async (name) => {
    expect(await call(upstreams[name], { begin: CLAUDE.begin, filler: [PING] })).toMatchObject(
      answered,
    );
  });

  it('takes a ping for the beginning of an answer', async () => {
    expect(await call(upstreams.anthropic, { filler: [PING] })).toMatchObject(answered);
  });

  it('does not count a ping as output', async () => {
    vi.stubEnv('MODEL_SLOW_RESPONSE_TIMEOUT', '500');

    expect(await call(upstreams.anthropic, { filler: [PING] })).toMatchObject(stopped('too_slow'));
  });

  describe("with Node's own limit of a silent connection", () => {
    /** It is 300 seconds, looked at about once a second. Here it is `bodyTimeout`, if given. */
    const spyOnConnections = (limit?: { bodyTimeout: number }) => {
      new Headers(); // Sets the dispatcher up.
      // Newer versions of Node keep it under the second name.
      const dispatcher = ['2', '1']
        .map((version) => (globalThis as any)[Symbol.for(`undici.globalDispatcher.${version}`)])
        .find(Boolean);
      const dispatch = dispatcher.dispatch.bind(dispatcher);
      return vi
        .spyOn(dispatcher, 'dispatch')
        .mockImplementation((options: any, handler) => dispatch({ ...options, ...limit }, handler));
    };

    beforeEach(() => {
      vi.stubEnv('MODEL_FIRST_CHUNK_TIMEOUT', '5000');
      vi.stubEnv('MODEL_STREAM_IDLE_TIMEOUT', '5000');
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each(['openai chat', 'google'])('%s: comments keep the connection', async (name) => {
      spyOnConnections({ bodyTimeout: 300 });

      expect(await call(upstreams[name], { filler: [COMMENT], parts: 40 })).toMatchObject(answered);
    });

    it('breaks a connection without them', async () => {
      spyOnConnections({ bodyTimeout: 300 });

      const execution = await call(upstreams['openai chat'], {
        begin: CHAT.begin,
        filler: [''],
        parts: 40,
      });

      expect(execution.ok).toBe(false);
      expect(execution).not.toMatchObject(stopped('stream_idle'));
    });

    it('stays off for Google, as the SDK has it', async () => {
      const connections = spyOnConnections();

      await call(upstreams.google, { filler: [COMMENT] });

      expect(connections.mock.calls[0][0]).toMatchObject({ bodyTimeout: 0, headersTimeout: 0 });
    });
  });

  it('waits as long as Cloudflare sends events without text', async () => {
    const { begin } = upstreams.cloudflare;

    expect(await call(upstreams.cloudflare, { filler: [begin] })).toMatchObject(answered);
  });

  it.each([
    ['pings', 'anthropic', PING],
    ['comments', 'anthropic', COMMENT],
    ['comments', 'openai chat', COMMENT],
  ])('waits for a summary as long as %s arrive from %s', async (_, name, filler) => {
    const { model, provider } = upstreams[name];
    const transport = await start(upstreams[name], { filler: [filler] });

    expect(
      await transport.stream({
        messages: [{ content: 'Question', role: 'user' }],
        model,
        provider,
      } as any),
    ).toMatchObject({ content: 'Hello' });
  });
});

/** Providers whose SDK or stream format needs more than the shared path gives. */
describe('ServerLLMTransport with a provider client of its own', () => {
  const CHUNK = 'data: {"id":"c","choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\n';

  let server: Server | undefined;
  /** Settles once the client has closed the connection. */
  let closed: Promise<void>;

  const serve = async (answer: (response: ServerResponse) => void) => {
    let onClose!: () => void;
    closed = new Promise((resolve) => (onClose = resolve));
    server = createServer((request, response) => {
      response.on('close', onClose);
      request.resume().on('end', () => answer(response));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  /** Answers with a first chunk, when there is one, and then keeps the connection open. */
  const hold = (chunk?: string) =>
    serve((response) => {
      if (!chunk) return;
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(chunk);
    });

  const runtimes: Record<string, (baseURL: string) => LobeRuntimeAI> = {
    azureai: createAzureAI,
    huggingface: (baseURL) => new providerRuntimeMap.huggingface({ apiKey: 'test', baseURL }),
  };

  const start = (provider: string, baseURL: string, abortSignal?: AbortSignal) => {
    const { transport } = createTransport(() => {
      throw new Error('not used');
    }, abortSignal);
    vi.mocked(initModelRuntimeFromDB).mockImplementation(
      async () => new ModelRuntime(runtimes[provider](baseURL)),
    );
    return transport.runAttempt(attempt(provider));
  };

  /** What the call came to, or that it still waits for the provider. */
  const soon = <T>(call: Promise<T>) =>
    Promise.race([
      call,
      new Promise<string>((resolve) => setTimeout(resolve, 2000, 'still waiting')),
    ]);

  afterEach(async () => {
    vi.unstubAllEnvs();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
  });

  describe.each(['azureai', 'huggingface'])('%s', (provider) => {
    it.each([
      ['before the answer', 'first_chunk', undefined],
      ['in the middle of the answer', 'stream_idle', CHUNK],
    ])('is let go when it falls silent %s', async (_when, stage, chunk) => {
      vi.stubEnv('MODEL_FIRST_CHUNK_TIMEOUT', chunk ? '10000' : '300');
      vi.stubEnv('MODEL_STREAM_IDLE_TIMEOUT', '300');

      expect(await soon(start(provider, await hold(chunk)))).toMatchObject({
        error: { error: { stage }, errorType: 'ProviderResponseTimeout' },
        ok: false,
      });
      expect(await soon(closed)).toBeUndefined();
    });

    it.each([
      ['before the answer', undefined],
      ['in the middle of the answer', CHUNK],
    ])('is let go when the user stops %s', async (_when, chunk) => {
      const user = new AbortController();
      const call = start(provider, await hold(chunk), user.signal);
      setTimeout(() => user.abort(), 300);

      expect(await soon(call)).not.toBe('still waiting');
      expect(await soon(closed)).toBeUndefined();
    });
  });
});
