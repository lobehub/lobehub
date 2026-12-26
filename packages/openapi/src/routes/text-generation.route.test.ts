// @vitest-environment node
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `POST /api/v1/text/generations` and `POST /api/v1/objects/generations` over
 * real HTTP: the real routes behind the `app.ts` auth and workspace
 * middlewares, real permission/scope gates and controller, on PGlite with real
 * `api_keys` rows. Only `AiGenerationService` (the paid model call) is faked.
 */
Object.assign(process.env, { NODE_ENV: process.env.NODE_ENV ?? 'test' });
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const holder = vi.hoisted(() => ({
  calls: [] as { ctor: unknown[]; input: any; kind: 'object' | 'text'; options: any }[],
  traced: [] as any[],
  tracingThrows: false,
  object: undefined as undefined | ((input: any, options: any) => Promise<unknown>),
  serverDB: undefined as unknown,
  text: undefined as undefined | ((input: any) => Promise<unknown>),
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => holder.serverDB,
}));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    ctor: unknown[];
    constructor(...args: unknown[]) {
      this.ctor = args.slice(1);
    }
    async generateText(input: any, options: any) {
      holder.calls.push({ ctor: this.ctor, input, kind: 'text', options });
      return holder.text
        ? holder.text(input)
        : { finishReason: 'stop', text: 'ok', usage: { totalTokens: 3 } };
    }
    async generateObject(input: any, options: any) {
      holder.calls.push({ ctor: this.ctor, input, kind: 'object', options });
      return holder.object ? holder.object(input, options) : { name: 'Peg hook' };
    }
  },
}));

vi.mock('@/server/services/llmGenerationTracing', () => ({
  getLLMGenerationTracingService: () => ({
    isEnabled: () => {
      if (holder.tracingThrows) throw new Error('tracing store down');
      return true;
    },
    record: async (params: unknown) => {
      holder.traced.push(params);
      return null;
    },
  }),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  after: (work: () => unknown) => {
    void work();
  },
}));

const { getTestDB } = await import('@/database/core/getTestDB');
const { apiKeys, users, workspaceMembers, workspaces } = await import('@/database/schemas');
const { hashApiKey } = await import('@lobechat/utils/server');
const { StructuredOutputError } = await import('@lobechat/model-runtime');
const { HTTPException } = await import('hono/http-exception');
const { errorInitFromException, renderApiError } = await import('../common/errors');
const { userAuthMiddleware } = await import('../middleware/auth');
const { workspaceAuthMiddleware } = await import('../middleware/workspace');
const { ObjectGenerationSchema, TextGenerationSchema } =
  await import('../types/text-generation.type');
const TextRoutes = (await import('./text.route')).default;
const ObjectRoutes = (await import('./objects.route')).default;

const serverDB = await getTestDB();
holder.serverDB = serverDB;

const app = new Hono().basePath('/api/v1');
app.onError((error, c) =>
  error instanceof HTTPException
    ? renderApiError(c, errorInitFromException(error))
    : renderApiError(c, { message: error.message, status: 500 }),
);
app.use('*', userAuthMiddleware);
app.use('*', workspaceAuthMiddleware);
app.route('/text', TextRoutes);
app.route('/objects', ObjectRoutes);

const OWNER = 'r6-text-owner';
const STRANGER = 'r6-text-stranger';
const WORKSPACE = 'r6-text-ws';

const KEYS = {
  modelInvoke: 'sk-lh-r6textmodelinvk1',
  read: 'sk-lh-r6textgenread001',
  workspace: 'sk-lh-r6textworkspace1',
  write: 'sk-lh-r6textgenwrite01',
} as const;

const SCHEMA = {
  additionalProperties: false,
  properties: { name: { type: 'string' } },
  required: ['name'],
  type: 'object',
};

const post = (
  path: 'objects' | 'text',
  body: unknown,
  init: { key?: string; workspaceId?: string } = {},
) =>
  app.request(`/api/v1/${path}/generations`, {
    body: JSON.stringify(body),
    headers: {
      'content-type': 'application/json',
      ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
      ...(init.workspaceId ? { 'x-workspace-id': init.workspaceId } : {}),
    },
    method: 'POST',
  });

const json = async (res: Response) => (await res.json()) as any;

beforeEach(async () => {
  holder.calls.length = 0;
  holder.traced.length = 0;
  holder.tracingThrows = false;
  holder.object = undefined;
  holder.text = undefined;
  await serverDB.delete(apiKeys);
  await serverDB.delete(workspaceMembers);
  await serverDB.delete(workspaces);
  await serverDB.delete(users);

  await serverDB.insert(users).values([{ id: OWNER }, { id: STRANGER }]);
  await serverDB
    .insert(workspaces)
    .values([{ id: WORKSPACE, name: 'R6 text', primaryOwnerId: OWNER, slug: 'r6-text' }]);
  await serverDB
    .insert(workspaceMembers)
    .values([{ role: 'owner', userId: OWNER, workspaceId: WORKSPACE }]);
  const key = (value: string, scopes: string[], workspaceId?: string) => ({
    key: value,
    keyHash: hashApiKey(value),
    name: value,
    scopes,
    userId: OWNER,
    workspaceId: workspaceId ?? null,
  });
  await serverDB
    .insert(apiKeys)
    .values([
      key(KEYS.write, ['generation:write']),
      key(KEYS.read, ['generation:read']),
      key(KEYS.modelInvoke, ['model:invoke']),
      key(KEYS.workspace, ['generation:write'], WORKSPACE),
    ]);
});

describe('authentication and API-key scopes', () => {
  it('answers 401 without credentials', async () => {
    for (const path of ['text', 'objects'] as const) {
      const res = await post(path, { prompt: 'hi', schema: SCHEMA });
      expect(res.status).toBe(401);
      expect((await json(res)).code).toBe('unauthorized');
    }
  });

  it('refuses a read-only key', async () => {
    for (const path of ['text', 'objects'] as const) {
      const res = await post(path, { prompt: 'hi', schema: SCHEMA }, { key: KEYS.read });
      expect(res.status).toBe(403);
      expect((await json(res)).code).toBe('insufficient_scope');
    }
    expect(holder.calls).toEqual([]);
  });

  it('accepts generation:write and the legacy model:invoke scope', async () => {
    for (const key of [KEYS.write, KEYS.modelInvoke]) {
      expect((await post('text', { prompt: 'hi' }, { key })).status).toBe(200);
      expect((await post('objects', { prompt: 'hi', schema: SCHEMA }, { key })).status).toBe(200);
    }
  });

  it('runs a workspace key inside its workspace', async () => {
    const res = await post('text', { prompt: 'hi' }, { key: KEYS.workspace });

    expect(res.status).toBe(200);
    expect(holder.calls[0].ctor).toEqual([OWNER, WORKSPACE]);
  });
});

describe('request validation', () => {
  it('needs a prompt or messages and rejects unknown fields', async () => {
    const cases = [
      {},
      { messages: [] },
      { prompt: '' },
      { prompt: 'hi', temperature: 3 },
      { prompt: 'hi', unknown: true },
      { messages: [{ content: 'hi', role: 'tool' }] },
    ];
    for (const body of cases) {
      const res = await post('text', body, { key: KEYS.write });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('validation_error');
    }
    expect(holder.calls).toEqual([]);
  });

  it('takes images only in user messages, as an http(s) or base64 image data URL', async () => {
    const image = (url: string) => ({ image_url: { url }, type: 'image_url' });
    const user = (content: unknown) => ({ messages: [{ content, role: 'user' }], schema: SCHEMA });
    const cases = [
      user([]),
      user([image('file:///etc/passwd')]),
      user([image('data:text/html;base64,PGgxPg==')]),
      user([image('data:image/png,not-base64')]),
      user([{ image_url: { url: 'https://example.com/a.png' }, type: 'video_url' }]),
      {
        messages: [{ content: [image('https://example.com/a.png')], role: 'system' }],
        schema: SCHEMA,
      },
      {
        messages: [{ content: [image('https://example.com/a.png')], role: 'assistant' }],
        schema: SCHEMA,
      },
    ];
    for (const body of cases) {
      const res = await post('objects', body, { key: KEYS.write });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('validation_error');
    }
    expect(holder.calls).toEqual([]);
  });

  it('needs an object schema and rejects root keywords the runtime would drop', async () => {
    const cases = [
      { prompt: 'hi' },
      { prompt: 'hi', schema: { properties: {}, type: 'array' } },
      { prompt: 'hi', schema: { ...SCHEMA, allOf: [] } },
      { prompt: 'hi', schema: SCHEMA, schemaName: 'has space' },
    ];
    for (const body of cases) {
      const res = await post('objects', body, { key: KEYS.write });
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('validation_error');
    }
    expect(holder.calls).toEqual([]);
  });

  it('needs a provider when a model is named', async () => {
    const res = await post('text', { model: 'gpt-5.4-mini', prompt: 'hi' }, { key: KEYS.write });

    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('validation_error');
  });
});

describe('text generation', () => {
  it('builds the messages, attributes spend to the API and keeps reasoning out of text', async () => {
    holder.text = async () => ({
      finishReason: 'stop',
      reasoning: 'The user wants one word.',
      text: 'Pegboard',
      usage: {
        inputCachedTokens: 4,
        outputReasoningTokens: 6,
        totalInputTokens: 12,
        totalOutputTokens: 9,
        totalTokens: 21,
      },
    });

    const res = await post(
      'text',
      {
        maxTokens: 50,
        messages: [{ content: 'Earlier question', role: 'user' }],
        model: 'deepseek-flash',
        prompt: 'One word?',
        provider: 'lobehub',
        system: 'Be brief.',
        temperature: 0,
      },
      { key: KEYS.write },
    );
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(TextGenerationSchema.parse(body.data)).toEqual({
      finishReason: 'stop',
      model: 'deepseek-flash',
      provider: 'lobehub',
      reasoning: 'The user wants one word.',
      text: 'Pegboard',
      usage: {
        cachedInputTokens: 4,
        inputTokens: 12,
        outputTokens: 9,
        reasoningTokens: 6,
        totalTokens: 21,
      },
    });
    expect(holder.calls[0].input).toEqual({
      maxTokens: 50,
      messages: [
        { content: 'Be brief.', role: 'system' },
        { content: 'Earlier question', role: 'user' },
        { content: 'One word?', role: 'user' },
      ],
      model: 'deepseek-flash',
      provider: 'lobehub',
      temperature: 0,
    });
    expect(holder.calls[0].options.metadata.trigger).toBe('api');
  });

  it('maps provider failures to a 500 upstream_error and budget refusals to their own status', async () => {
    holder.text = async () => {
      throw { error: { message: 'upstream exploded' }, errorType: 'ProviderBizError' };
    };
    const upstream = await post('text', { prompt: 'hi' }, { key: KEYS.write });
    expect(upstream.status).toBe(500);
    expect(await json(upstream)).toMatchObject({ code: 'upstream_error' });
    expect((await post('text', { prompt: 'hi' }, { key: KEYS.write })).status).toBe(500);

    holder.text = async () => {
      throw { errorType: 429 };
    };
    const limited = await post('text', { prompt: 'hi' }, { key: KEYS.write });
    expect(limited.status).toBe(429);
    expect((await json(limited)).code).toBe('rate_limited');
  });
});

describe('generation tracing', () => {
  it('answers a successful text generation even when tracing throws', async () => {
    holder.tracingThrows = true;

    const res = await post('text', { prompt: 'hi' }, { key: KEYS.write });

    expect(res.status).toBe(200);
    expect((await json(res)).data.text).toBe('ok');
  });

  const keyIdOf = async (key: string) =>
    (await serverDB.query.apiKeys.findFirst({ where: (t, { eq }) => eq(t.key, key) }))!.id;

  it('records an object generation under its own scenario with the key that made it', async () => {
    const res = await post(
      'objects',
      { prompt: 'hi', schema: SCHEMA, schemaName: 'concept' },
      { key: KEYS.write },
    );

    expect(res.status).toBe(200);
    expect(holder.calls[0].options.tracing).toEqual({
      metadata: { apiKeyId: await keyIdOf(KEYS.write) },
      scenario: 'api_objects_generate',
      schemaName: 'concept',
    });
  });

  it('records a text generation, failures included', async () => {
    holder.text = async () => ({
      finishReason: 'stop',
      text: 'Pegboard',
      usage: { cost: 0.002, totalInputTokens: 12, totalOutputTokens: 9, totalTokens: 21 },
    });
    await post(
      'text',
      { model: 'deepseek-flash', prompt: 'One word?', provider: 'lobehub', system: 'Be brief.' },
      { key: KEYS.workspace },
    );
    holder.text = async () => {
      throw { error: { message: 'upstream exploded' }, errorType: 'ProviderBizError' };
    };
    await post('text', { prompt: 'hi' }, { key: KEYS.write });

    expect(holder.traced).toHaveLength(2);
    expect(holder.traced[0]).toMatchObject({
      costUsd: 0.002,
      inputTokens: 12,
      metadata: { apiKeyId: await keyIdOf(KEYS.workspace) },
      model: 'deepseek-flash',
      outputTokens: 9,
      payload: { output: 'Pegboard', systemPrompt: 'Be brief.' },
      provider: 'lobehub',
      scenario: 'api_text_generate',
      success: true,
      trigger: 'api',
      userId: OWNER,
      workspaceId: WORKSPACE,
    });
    expect(holder.traced[0].latencyMs).toEqual(expect.any(Number));
    expect(holder.traced[1]).toMatchObject({
      errorCode: 'ProviderBizError',
      errorDetail: 'upstream exploded',
      scenario: 'api_text_generate',
      success: false,
    });
  });
});

describe('object generation', () => {
  it('passes the schema through and answers { object }', async () => {
    const res = await post(
      'objects',
      {
        model: 'deepseek-flash',
        prompt: 'A pegboard hook',
        provider: 'lobehub',
        schema: SCHEMA,
        schemaDescription: 'One concept',
        schemaName: 'concept',
        strict: true,
      },
      { key: KEYS.write },
    );
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(ObjectGenerationSchema.parse(body.data)).toEqual({
      model: 'deepseek-flash',
      object: { name: 'Peg hook' },
      provider: 'lobehub',
      usage: null,
    });
    expect(holder.calls[0].input).toMatchObject({
      messages: [{ content: 'A pegboard hook', role: 'user' }],
      schema: { description: 'One concept', name: 'concept', schema: SCHEMA, strict: true },
    });
  });

  it("records the caller's metadata on the generation's tracing row", async () => {
    const metadata = { 'acme.sessionId': 's-1', 'acme.step': 2 };

    const object = await post(
      'objects',
      { metadata, model: 'deepseek-flash', prompt: 'A hook', provider: 'lobehub', schema: SCHEMA },
      { key: KEYS.write },
    );
    holder.text = async () => ({ finishReason: 'stop', text: 'Hi', usage: undefined });
    const text = await post(
      'text',
      { metadata, model: 'gpt-5-mini', prompt: 'Hi', provider: 'openai' },
      { key: KEYS.write },
    );

    expect(object.status).toBe(200);
    expect(text.status).toBe(200);
    expect(holder.calls[0].options.tracing.metadata).toEqual({
      apiKeyId: expect.any(String),
      client: metadata,
    });
    expect(holder.traced).toHaveLength(1);
    expect(holder.traced[0].metadata).toEqual({ apiKeyId: expect.any(String), client: metadata });
  });

  it('answers 400 for metadata over the limits', async () => {
    const res = await post(
      'objects',
      { metadata: { 'bad key': 1 }, prompt: 'A hook', schema: SCHEMA },
      { key: KEYS.write },
    );

    expect(res.status).toBe(400);
    expect(holder.calls).toHaveLength(0);
  });

  it('runs the reasoning effort the caller picks, as the app does for the model', async () => {
    const generate = (reasoningEffort?: string) =>
      post(
        'objects',
        {
          model: 'deepseek-flash',
          prompt: 'hi',
          provider: 'lobehub',
          reasoningEffort,
          schema: SCHEMA,
        },
        { key: KEYS.write },
      );

    for (const level of ['none', 'high', undefined]) {
      expect((await generate(level)).status).toBe(200);
    }

    expect(
      holder.calls.map(({ input }) => ({
        reasoning_effort: input.reasoning_effort,
        thinking: input.thinking,
      })),
    ).toEqual([
      { reasoning_effort: undefined, thinking: { type: 'disabled' } },
      { reasoning_effort: 'high', thinking: { type: 'enabled' } },
      { reasoning_effort: undefined, thinking: undefined },
    ]);
  });

  it('refuses an effort the model does not offer before calling it', async () => {
    const medium = await post(
      'objects',
      {
        model: 'deepseek-flash',
        prompt: 'hi',
        provider: 'lobehub',
        reasoningEffort: 'medium',
        schema: SCHEMA,
      },
      { key: KEYS.write },
    );
    const noControl = await post(
      'objects',
      {
        model: 'no-such-model',
        prompt: 'hi',
        provider: 'openai',
        reasoningEffort: 'high',
        schema: SCHEMA,
      },
      { key: KEYS.write },
    );
    const unknown = await post(
      'objects',
      { prompt: 'hi', reasoningEffort: 'turbo', schema: SCHEMA },
      { key: KEYS.write },
    );

    for (const res of [medium, noControl, unknown]) {
      expect(res.status).toBe(400);
      expect((await json(res)).code).toBe('validation_error');
    }
    expect(holder.calls).toEqual([]);
  });

  it('answers the tokens the call used, cached input included', async () => {
    holder.object = async (_input, options) => {
      await options.onUsage({
        inputCachedTokens: 8,
        outputReasoningTokens: 2,
        totalInputTokens: 12,
        totalOutputTokens: 9,
        totalTokens: 21,
      });
      return { name: 'Peg hook' };
    };

    const res = await post(
      'objects',
      { model: 'deepseek-flash', prompt: 'A pegboard hook', provider: 'lobehub', schema: SCHEMA },
      { key: KEYS.write },
    );
    const body = await json(res);

    expect(res.status).toBe(200);
    expect(ObjectGenerationSchema.parse(body.data).usage).toEqual({
      cachedInputTokens: 8,
      inputTokens: 12,
      outputTokens: 9,
      reasoningTokens: 2,
      totalTokens: 21,
    });
  });

  it('answers 422 when the reply is not an object for the schema', async () => {
    for (const reply of [
      async () => {
        throw new StructuredOutputError('not json');
      },
      async () => undefined,
      async () => ['a list'],
    ]) {
      holder.object = reply;
      const res = await post('objects', { prompt: 'hi', schema: SCHEMA }, { key: KEYS.write });
      expect(res.status).toBe(422);
      expect((await json(res)).code).toBe('unprocessable_entity');
    }
  });

  it('passes text and image parts of a user message through to the model', async () => {
    const content = [
      { text: 'What product is in this reference?', type: 'text' },
      { image_url: { detail: 'low', url: 'https://example.com/hood.png' }, type: 'image_url' },
      { image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' }, type: 'image_url' },
    ];
    const res = await post(
      'objects',
      { messages: [{ content, role: 'user' }], schema: SCHEMA, system: 'Name the product.' },
      { key: KEYS.write },
    );

    expect(res.status).toBe(200);
    expect(holder.calls[0].input.messages).toEqual([
      { content: 'Name the product.', role: 'system' },
      { content, role: 'user' },
    ]);
  });
});

describe('stream: true', () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const decoder = new TextDecoder();
  const next = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
    decoder.decode((await reader.read()).value);
  const events = (text: string) =>
    text
      .split('\n\n')
      .filter((block) => block.startsWith('event:'))
      .map((block) => ({
        data: JSON.parse(/^data: (.*)$/m.exec(block)![1]),
        event: /^event: (.*)$/m.exec(block)![1],
      }));

  it('opens the event stream before the model answers, then sends the result as one event', async () => {
    const reply = deferred<unknown>();
    holder.object = () => reply.promise;

    const res = await post(
      'objects',
      { prompt: 'hi', schema: SCHEMA, stream: true },
      { key: KEYS.write },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    expect(await next(reader)).toMatch(/^:/);

    reply.resolve({ name: 'Peg hook' });
    let rest = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      rest += decoder.decode(chunk.value);
    const [completed] = events(rest);
    expect(completed.event).toBe('generation.completed');
    expect(completed.data.success).toBe(true);
    expect(ObjectGenerationSchema.parse(completed.data.data).object).toEqual({ name: 'Peg hook' });
  });

  it('keeps the stream alive with a comment every 15 seconds while the model works', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const reply = deferred<unknown>();
      holder.text = () => reply.promise;

      const res = await post('text', { prompt: 'hi', stream: true }, { key: KEYS.write });
      const reader = res.body!.getReader();
      await next(reader);

      vi.advanceTimersByTime(15_000);
      expect(await next(reader)).toMatch(/^: keepalive/);

      reply.resolve({ finishReason: 'stop', text: 'done' });
      const text = await new Response(
        new ReadableStream({
          async pull(controller) {
            const chunk = await reader.read();
            if (chunk.done) controller.close();
            else controller.enqueue(chunk.value);
          },
        }),
      ).text();
      expect(TextGenerationSchema.parse(events(text)[0].data.data).text).toBe('done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends a failure as an error event with the ApiError body', async () => {
    holder.object = async () => {
      throw new StructuredOutputError('not json');
    };

    const res = await post(
      'objects',
      { prompt: 'hi', schema: SCHEMA, stream: true },
      { key: KEYS.write },
    );
    const [failed] = events(await res.text());

    expect(res.status).toBe(200);
    expect(failed.event).toBe('error');
    expect(failed.data).toMatchObject({ code: 'unprocessable_entity', success: false });
  });

  it('still refuses with an HTTP error before opening the stream', async () => {
    const res = await post(
      'objects',
      { prompt: 'hi', schema: SCHEMA, stream: true },
      { key: KEYS.read },
    );

    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(holder.calls).toEqual([]);
  });
});
