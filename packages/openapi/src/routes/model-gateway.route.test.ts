import type { MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { errorInitFromException, renderApiError } from '../common/errors';
import { anthropicErrors, openAIErrors } from '../middleware/vendor-errors';
import type * as HeterogeneousDirectService from '../services/heterogeneous-direct.service';
import type { GatewayModel } from '../services/model-gateway.service';
import { protocolStream, readDataEvents } from '../services/model-gateway.test-helpers';

const gateway = vi.hoisted(() => ({
  findModel: vi.fn(),
  invoke: vi.fn(),
  listChatModels: vi.fn(),
  resolveModel: vi.fn(),
}));
const invokeServerDefaultModel = vi.hoisted(() => vi.fn());

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromServerConfig: vi.fn(),
  resolveServerDefaultHeterogeneousModel: vi.fn(),
}));
vi.mock('../services/model-gateway.service', () => ({
  ModelGatewayService: class {
    findModel = gateway.findModel;
    invoke = gateway.invoke;
    listChatModels = gateway.listChatModels;
    resolveModel = gateway.resolveModel;
  },
}));
vi.mock('./model-gateway.middleware', () => {
  const pass: MiddlewareHandler = async (_c, next) => next();
  return { requireGatewayInvoke: pass, requireGatewayList: pass };
});
vi.mock('../middleware/hetero-operation-auth', () => ({
  requireHeteroModelInvocation: (): MiddlewareHandler => async (c, next) => {
    c.set(
      'heteroOperationClaims' as never,
      { model: 'deepseek-v4-pro', operation_id: 'relay-run', provider_id: 'lobehub' } as never,
    );
    c.set('heteroAgentType' as never, 'kimi-code' as never);
    await next();
  },
}));
vi.mock('../services/heterogeneous-direct.service', async (importOriginal) => {
  const actual = await importOriginal<typeof HeterogeneousDirectService>();
  return { ...actual, invokeServerDefaultModel };
});

const [{ default: anthropicRoutes }, { default: openaiRoutes }] = await Promise.all([
  import('./anthropic.route'),
  import('./openai.route'),
]);

const app = new Hono();
app.use('/openai/*', openAIErrors);
app.use('/anthropic/*', anthropicErrors);
// Stands in for `userAuthMiddleware`: a LobeHub credential identifies a user.
app.use('*', async (c, next) => {
  c.set('userId' as never, (c.req.header('x-test-user') ?? null) as never);
  await next();
});
app.onError((error, c) =>
  error instanceof HTTPException
    ? renderApiError(c, errorInitFromException(error))
    : c.text(error.message, 500),
);
app.route('/openai', openaiRoutes);
app.route('/anthropic', anthropicRoutes);

const MODELS: GatewayModel[] = [
  {
    displayName: 'DeepSeek Flash',
    id: 'lobehub/deepseek-flash',
    model: 'deepseek-flash',
    provider: 'lobehub',
    releasedAt: '2026-04-01',
  },
  {
    displayName: 'GPT-4o',
    id: 'openrouter/openai/gpt-4o',
    model: 'openai/gpt-4o',
    provider: 'openrouter',
  },
  { displayName: 'Claude', id: 'anthropic/claude-x', model: 'claude-x', provider: 'anthropic' },
];

const signedIn = { 'content-type': 'application/json', 'x-test-user': 'user-1' };
const post = (path: string, body: unknown, headers: Record<string, string> = signedIn) =>
  app.request(path, { body: JSON.stringify(body), headers, method: 'POST' });

const TURN = [
  { data: 'Hello', type: 'text' },
  { data: { totalInputTokens: 3, totalOutputTokens: 1, totalTokens: 4 }, type: 'usage' },
  { data: 'stop', type: 'stop' },
];

describe('OpenAI / Anthropic compatible model routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gateway.listChatModels.mockResolvedValue(MODELS);
    gateway.findModel.mockImplementation(async (id: string) =>
      MODELS.find((model) => model.id === id || model.model === id),
    );
    gateway.resolveModel.mockImplementation(async (id: string) => {
      const model = MODELS.find((item) => item.id === id || item.model === id);
      if (!model) throw new HTTPException(404, { message: `The model '${id}' does not exist` });
      return model;
    });
    gateway.invoke.mockImplementation(async () => protocolStream(TURN));
  });

  describe('model lists', () => {
    it('lists the caller’s chat models in the OpenAI shape', async () => {
      const response = await app.request('/openai/v1/models', { headers: signedIn });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        data: [
          {
            created: Date.parse('2026-04-01') / 1000,
            id: 'lobehub/deepseek-flash',
            object: 'model',
            owned_by: 'lobehub',
          },
          { created: 0, id: 'openrouter/openai/gpt-4o', object: 'model', owned_by: 'openrouter' },
          { created: 0, id: 'anthropic/claude-x', object: 'model', owned_by: 'anthropic' },
        ],
        object: 'list',
      });
    });

    it.each([
      '/openai/v1/models/openrouter/openai/gpt-4o',
      '/openai/v1/models/openrouter%2Fopenai%2Fgpt-4o',
    ])('retrieves a model whose id contains slashes at %s', async (path) => {
      const response = await app.request(path, { headers: signedIn });

      await expect(response.json()).resolves.toMatchObject({ id: 'openrouter/openai/gpt-4o' });
      expect(gateway.findModel).toHaveBeenCalledWith('openrouter/openai/gpt-4o');
    });

    it('answers an unknown model with a 404 in each vendor’s shape', async () => {
      const openai = await app.request('/openai/v1/models/nope', { headers: signedIn });
      const anthropic = await app.request('/anthropic/v1/models/nope', { headers: signedIn });

      expect(openai.status).toBe(404);
      await expect(openai.json()).resolves.toMatchObject({
        error: { code: 'not_found', param: null, type: 'not_found_error' },
      });
      expect(anthropic.status).toBe(404);
      await expect(anthropic.json()).resolves.toMatchObject({
        error: { type: 'not_found_error' },
        type: 'error',
      });
    });

    it('pages the Anthropic list with limit, after_id and before_id', async () => {
      const first = await (
        await app.request('/anthropic/v1/models?limit=2', { headers: signedIn })
      ).json();
      const next = await (
        await app.request('/anthropic/v1/models?limit=2&after_id=openrouter/openai/gpt-4o', {
          headers: signedIn,
        })
      ).json();
      const before = await (
        await app.request('/anthropic/v1/models?limit=1&before_id=anthropic/claude-x', {
          headers: signedIn,
        })
      ).json();

      expect(first).toEqual({
        data: [
          {
            created_at: '2026-04-01T00:00:00.000Z',
            display_name: 'DeepSeek Flash',
            id: 'lobehub/deepseek-flash',
            type: 'model',
          },
          {
            created_at: '1970-01-01T00:00:00Z',
            display_name: 'GPT-4o',
            id: 'openrouter/openai/gpt-4o',
            type: 'model',
          },
        ],
        first_id: 'lobehub/deepseek-flash',
        has_more: true,
        last_id: 'openrouter/openai/gpt-4o',
      });
      expect(next).toMatchObject({ data: [{ id: 'anthropic/claude-x' }], has_more: false });
      expect(before).toMatchObject({ data: [{ id: 'openrouter/openai/gpt-4o' }], has_more: true });
    });

    it('asks for a credential in the vendor’s shape', async () => {
      const response = await app.request('/anthropic/v1/models');

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        error: { message: 'Authentication required', type: 'authentication_error' },
        type: 'error',
      });
    });
  });

  describe('POST /openai/v1/chat/completions', () => {
    it('answers a plain request with one chat.completion', async () => {
      const response = await post('/openai/v1/chat/completions', {
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'deepseek-flash',
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        choices: [{ finish_reason: 'stop', message: { content: 'Hello', role: 'assistant' } }],
        model: 'lobehub/deepseek-flash',
        object: 'chat.completion',
        usage: { completion_tokens: 1, prompt_tokens: 3, total_tokens: 4 },
      });
      expect(gateway.invoke).toHaveBeenCalledWith(
        MODELS[0],
        expect.objectContaining({ messages: [{ content: 'Hi', role: 'user' }] }),
        expect.any(AbortSignal),
      );
    });

    it('streams chunks when asked', async () => {
      const response = await post('/openai/v1/chat/completions', {
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'lobehub/deepseek-flash',
        stream: true,
      });

      expect(response.headers.get('content-type')).toBe('text/event-stream');
      const events = await readDataEvents(response.body!);
      expect(events.at(-1)).toBe('[DONE]');
      expect(events[1].choices[0].delta).toEqual({ content: 'Hello' });
    });

    it('refuses a request without a model before calling one', async () => {
      const response = await post('/openai/v1/chat/completions', {
        messages: [{ content: 'Hi', role: 'user' }],
      });

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'validation_error', type: 'invalid_request_error' },
      });
      expect(gateway.invoke).not.toHaveBeenCalled();
    });

    it('keeps a provider refusal’s status and retry hint', async () => {
      gateway.invoke.mockRejectedValue({ error: 'slow down', errorType: 'RateLimitExceeded' });

      const response = await post('/openai/v1/chat/completions', {
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'deepseek-flash',
      });

      expect(response.status).toBe(429);
      expect(response.headers.get('x-should-retry')).toBe('true');
      await expect(response.json()).resolves.toMatchObject({
        error: { message: expect.stringContaining('slow down'), type: 'rate_limit_error' },
      });
    });

    it('turns a stream that fails partway into an error response', async () => {
      gateway.invoke.mockResolvedValue(
        protocolStream([
          { data: 'Hel', type: 'text' },
          { data: { message: 'connection reset' }, type: 'error' },
        ]),
      );

      const response = await post('/openai/v1/chat/completions', {
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'deepseek-flash',
      });

      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toMatchObject({
        error: { message: expect.stringContaining('connection reset'), type: 'api_error' },
      });
    });
  });

  describe('POST /anthropic/v1/messages', () => {
    it('serves a LobeHub credential from the caller’s own models', async () => {
      const response = await post('/anthropic/v1/messages', {
        max_tokens: 64,
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'claude-x',
        tool_choice: { type: 'any' },
        tools: [{ input_schema: { type: 'object' }, name: 'lookup' }],
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        content: [{ text: 'Hello', type: 'text' }],
        model: 'anthropic/claude-x',
        stop_reason: 'end_turn',
        type: 'message',
        usage: { input_tokens: 3, output_tokens: 1 },
      });
      expect(gateway.invoke).toHaveBeenCalledWith(
        MODELS[2],
        expect.objectContaining({ max_tokens: 64, tool_choice: 'required' }),
        expect.any(AbortSignal),
      );
      expect(invokeServerDefaultModel).not.toHaveBeenCalled();
    });

    it('streams Messages API events when asked', async () => {
      const response = await post('/anthropic/v1/messages', {
        messages: [{ content: 'Hi', role: 'user' }],
        model: 'anthropic/claude-x',
        stream: true,
      });
      const text = await response.text();

      expect(text).toContain('event: message_start');
      expect(text).toContain('"text":"Hello"');
      expect(text).toContain('event: message_stop');
    });

    it('leaves a request without a LobeHub credential to the agent relay', async () => {
      invokeServerDefaultModel.mockResolvedValue({ response: { body: protocolStream(TURN) } });

      const response = await post(
        '/anthropic/v1/messages',
        {
          messages: [{ content: 'Hi', role: 'user' }],
          model: 'lobehub/deepseek-v4-pro',
          stream: true,
        },
        { 'content-type': 'application/json' },
      );

      expect(response.status).toBe(200);
      expect(invokeServerDefaultModel).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'deepseek-v4-pro', operationId: 'relay-run' }),
      );
      expect(gateway.resolveModel).not.toHaveBeenCalled();
    });
  });
});
