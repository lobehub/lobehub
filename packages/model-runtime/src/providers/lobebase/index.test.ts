// @vitest-environment node
import lobebaseModels from 'model-bank/lobebase';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { LobeLobeBaseAI } from './index';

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

describe('LobeLobeBaseAI', () => {
  // The first routed chat lazily imports every provider SDK, which takes a few
  // seconds and would otherwise eat the first case's default timeout.
  beforeAll(async () => {
    await import('../../core/RouterRuntime/baseRuntimeMap');
  }, 30_000);

  afterEach(() => {
    mockFetch.mockReset();
  });

  /**
   * Assert the real outgoing request: LobeBase serves each vendor's own API
   * shape, so the endpoint and credential header differ per route.
   */
  describe('chat routing', () => {
    it.each([
      ['claude-sonnet-5-5', 'https://api.lobebase.com/v1/messages', 'x-api-key'],
      [
        'gemini-3.8-flash',
        'https://api.lobebase.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse',
        'x-goog-api-key',
      ],
      ['gpt-6.2-sol', 'https://api.lobebase.com/v1/responses', 'authorization'],
      // The xAI runtime uses xAI's Responses API.
      ['grok-4.7', 'https://api.lobebase.com/v1/responses', 'authorization'],
      ['glm-5.3', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      ['kimi-k3', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      ['deepseek-flash', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      ['qwen3.8-max', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      ['mimo-v2.6-flash', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      ['MiniMax-M3.1-Flash', 'https://api.lobebase.com/v1/chat/completions', 'authorization'],
      // A model LobeBase adds later, unknown to the bundled catalog.
      ['claude-next-preview', 'https://api.lobebase.com/v1/messages', 'x-api-key'],
    ])('sends %s to %s', async (model, url, authHeader) => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeLobeBaseAI({ apiKey: 'lb-test-key' });

      await instance
        .chat({ messages: [{ content: 'hi', role: 'user' }], model, temperature: 0 })
        .catch(() => {});

      expect(mockFetch).toHaveBeenCalled();
      const request = requestOf(mockFetch.mock.calls[0]);
      expect(request.url).toBe(url);
      expect(request.headers.get(authHeader)).toContain('lb-test-key');
    });

    it.each(['https://lb.example.com', 'https://lb.example.com/v1', 'https://lb.example.com/v1/'])(
      'uses a custom endpoint %s without doubling the version',
      async (baseURL) => {
        mockFetch.mockImplementation(failWith400);
        const instance = new LobeLobeBaseAI({ apiKey: 'lb-test-key', baseURL });

        for (const model of ['claude-sonnet-5-5', 'grok-4.7']) {
          await instance
            .chat({ messages: [{ content: 'hi', role: 'user' }], model, temperature: 0 })
            .catch(() => {});
        }

        expect(mockFetch.mock.calls.map((call) => requestOf(call).url)).toEqual([
          'https://lb.example.com/v1/messages',
          'https://lb.example.com/v1/responses',
        ]);
      },
    );
  });

  describe('models', () => {
    it('lists the models the key can call from GET /v1/models', async () => {
      mockFetch.mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                { created: 1, id: 'claude-sonnet-5-5', object: 'model', owned_by: 'lobebase' },
                { created: 1, id: 'gpt-6.2-sol', object: 'model', owned_by: 'lobebase' },
              ],
              object: 'list',
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
      );
      const instance = new LobeLobeBaseAI({ apiKey: 'lb-test-key' });

      const models = await instance.models();

      const request = requestOf(mockFetch.mock.calls[0]);
      expect(request.url).toBe('https://api.lobebase.com/v1/models');
      expect(request.headers.get('authorization')).toBe('Bearer lb-test-key');
      expect(models?.map((model) => model.id)).toEqual(['claude-sonnet-5-5', 'gpt-6.2-sol']);
    });
  });

  describe('bundled catalog', () => {
    it('resolves every listed model to an official card', () => {
      // `aiModels/lobebase.ts` skips ids its vendor card no longer has; a
      // renamed vendor model must be renamed in the LobeBase list as well.
      expect(lobebaseModels.length).toBe(44);
      expect(new Set(lobebaseModels.map((model) => model.id)).size).toBe(lobebaseModels.length);
    });
  });
});
