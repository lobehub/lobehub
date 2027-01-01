// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeTeapotRouterAI } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const failWith400 = async () =>
  new Response(JSON.stringify({ error: { message: 'stop' } }), {
    headers: { 'content-type': 'application/json' },
    status: 400,
  });

const firstRequest = () => {
  const [input, init] = mockFetch.mock.calls[0] as [RequestInfo | URL, RequestInit | undefined];
  const url = input instanceof Request ? input.url : input.toString();
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));

  return { headers, url };
};

testProvider({
  Runtime: LobeTeapotRouterAI,
  provider: ModelProvider.TeapotRouter,
  defaultBaseURL: 'https://api.teapotrouter.com/v1',
  chatDebugEnv: 'DEBUG_TEAPOTROUTER_CHAT_COMPLETION',
  // A neutral id: the shared suite asserts the payload passes through untouched, which does not
  // hold for the Claude id (`top_p` is not forwarded). The real ids have the routing tests below.
  chatModel: 'test-model',
  test: {
    skipErrorHandle: true,
  },
});

describe('LobeTeapotRouterAI', () => {
  afterEach(() => {
    mockFetch.mockReset();
  });

  /**
   * Assert the real outgoing request. LobeChat sends GPT-5 and later models through
   * the Responses API whatever the provider, so the endpoint differs per model.
   */
  describe('chat routing', () => {
    it.each([
      ['claude-sonnet-5-5', 'https://api.teapotrouter.com/v1/chat/completions'],
      ['gpt-6.3-astra', 'https://api.teapotrouter.com/v1/responses'],
    ])('sends %s to %s with the key as a bearer token', async (model, url) => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeTeapotRouterAI({ apiKey: 'tr-test-key' });

      await instance
        .chat({ messages: [{ content: 'hi', role: 'user' }], model, temperature: 0 })
        .catch(() => {});

      expect(mockFetch).toHaveBeenCalled();
      const request = firstRequest();
      expect(request.url).toBe(url);
      expect(request.headers.get('authorization')).toContain('tr-test-key');
    });

    it('sends requests to a custom endpoint', async () => {
      mockFetch.mockImplementation(failWith400);
      const instance = new LobeTeapotRouterAI({
        apiKey: 'tr-test-key',
        baseURL: 'https://teapot.example.com/v1',
      });

      await instance
        .chat({ messages: [{ content: 'hi', role: 'user' }], model: 'claude-sonnet-5-5' })
        .catch(() => {});

      expect(firstRequest().url).toBe('https://teapot.example.com/v1/chat/completions');
    });
  });

  describe('models', () => {
    it('lists the models the key can call from GET /v1/models', async () => {
      mockFetch.mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                { created: 1, id: 'claude-sonnet-5-5', object: 'model', owned_by: 'teapot' },
                { created: 1, id: 'gpt-6.3-astra', object: 'model', owned_by: 'teapot' },
              ],
              object: 'list',
            }),
            { headers: { 'content-type': 'application/json' }, status: 200 },
          ),
      );
      const instance = new LobeTeapotRouterAI({ apiKey: 'tr-test-key' });

      const models = await instance.models();

      const request = firstRequest();
      expect(request.url).toBe('https://api.teapotrouter.com/v1/models');
      expect(request.headers.get('authorization')).toContain('tr-test-key');
      expect(models?.map((model) => model.id)).toEqual(['claude-sonnet-5-5', 'gpt-6.3-astra']);
    });
  });
});
