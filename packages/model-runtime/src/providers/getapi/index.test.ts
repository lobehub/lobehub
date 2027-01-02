// @vitest-environment node
import type { ChatModelCard } from '@lobechat/types';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { LobeGetAPIAI } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const requestOf = (call: unknown[]) => {
  const [input, init] = call as [RequestInfo | URL, RequestInit | undefined];
  const url = input instanceof Request ? input.url : input.toString();
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));

  return { headers, url };
};

const failWith400 = async () =>
  new Response(JSON.stringify({ error: { message: 'stop' } }), {
    headers: { 'content-type': 'application/json' },
    status: 400,
  });

describe('LobeGetAPIAI', () => {
  beforeAll(async () => {
    await import('../../core/RouterRuntime/baseRuntimeMap');
  }, 30_000);

  afterEach(() => {
    mockFetch.mockReset();
  });

  describe('chat routing', () => {
    it.each([
      ['anthropic/claude-sonnet-5.6', 'https://api.getapi.pro/v1/messages', 'x-api-key'],
      [
        'google/gemini-4-carbon',
        'https://api.getapi.pro/v1beta/models/google/gemini-4-carbon:streamGenerateContent?alt=sse',
        'x-goog-api-key',
      ],
      ['openai/gpt-6.3-astra', 'https://api.getapi.pro/v1/responses', 'authorization'],
      ['openai/gpt-6-luna', 'https://api.getapi.pro/v1/responses', 'authorization'],
      [
        'deepseek/deepseek-v4-pro-0813',
        'https://api.getapi.pro/v1/chat/completions',
        'authorization',
      ],
      ['moonshotai/kimi-k3.1-pro', 'https://api.getapi.pro/v1/chat/completions', 'authorization'],
      ['minimax/minimax-m4', 'https://api.getapi.pro/v1/chat/completions', 'authorization'],
      ['qwen/qwen4-max', 'https://api.getapi.pro/v1/chat/completions', 'authorization'],
      ['x-ai/grok-4.7', 'https://api.getapi.pro/v1/responses', 'authorization'],
    ])('sends %s to %s', async (model, url, authHeader) => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeGetAPIAI({ apiKey: 'test-getapi-key' });

      await instance
        .chat({ messages: [{ content: 'hi', role: 'user' }], model, temperature: 0 })
        .catch(() => {});

      expect(mockFetch).toHaveBeenCalled();
      const request = requestOf(mockFetch.mock.calls[0]);
      expect(request.url).toBe(url);
      expect(request.headers.get(authHeader)).toContain('test-getapi-key');
    });

    it.each([
      'https://proxy.example.com',
      'https://proxy.example.com/v1',
      'https://proxy.example.com/v1/',
    ])('normalizes custom endpoint %s without doubling /v1', async (baseURL) => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeGetAPIAI({ apiKey: 'test-getapi-key', baseURL });

      for (const model of ['anthropic/claude-sonnet-5.6', 'openai/gpt-6-luna']) {
        await instance
          .chat({ messages: [{ content: 'hi', role: 'user' }], model, temperature: 0 })
          .catch(() => {});
      }

      expect(mockFetch.mock.calls.map((call) => requestOf(call).url)).toEqual([
        'https://proxy.example.com/v1/messages',
        'https://proxy.example.com/v1/responses',
      ]);
    });

    it('preserves per-user prompt_cache_key for namespaced OpenAI models', async () => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeGetAPIAI({ apiKey: 'test-getapi-key' });

      await instance
        .chat(
          { messages: [{ content: 'hi', role: 'user' }], model: 'openai/gpt-6-luna', temperature: 0 },
          { user: 'user-123' },
        )
        .catch(() => {});

      const [input, init] = mockFetch.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined];
      const rawBody =
        typeof init?.body === 'string'
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : '';
      expect(JSON.parse(rawBody)).toMatchObject({
        prompt_cache_key: 'lobe:user-123:openai/gpt-6-luna',
      });
    });
  });

  describe('models', () => {
    it('lists canonical model IDs from GET /v1/models', async () => {
      mockFetch.mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  created: 1,
                  id: 'anthropic/claude-sonnet-5.6',
                  object: 'model',
                  owned_by: 'anthropic',
                },
                { created: 1, id: 'openai/gpt-6-luna', object: 'model', owned_by: 'openai' },
              ],
              object: 'list',
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
      );
      const instance = new LobeGetAPIAI({ apiKey: 'test-getapi-key' });

      const models = await instance.models();

      const request = requestOf(mockFetch.mock.calls[0]);
      expect(request.url).toBe('https://api.getapi.pro/v1/models');
      expect(request.headers.get('authorization')).toBe('Bearer test-getapi-key');
      expect(models?.map((model: ChatModelCard) => model.id)).toEqual([
        'anthropic/claude-sonnet-5.6',
        'openai/gpt-6-luna',
      ]);
    });
  });
});
