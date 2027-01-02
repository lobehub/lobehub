// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as modelParse from '../../utils/modelParse';
import { LobeHopBaseAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

type RouterForTest = {
  apiType: string;
  models?: string[];
  options: { baseURL?: string };
};

const resolveRouters = (baseURL?: string, model?: string) =>
  (typeof params.routers === 'function'
    ? params.routers({ apiKey: 'test_api_key', baseURL }, { model })
    : params.routers) as RouterForTest[];

describe('LobeHopBaseAI', () => {
  let instance: InstanceType<typeof LobeHopBaseAI>;

  beforeEach(() => {
    loadModelsMock.mockResolvedValue([]);
    instance = new LobeHopBaseAI({ apiKey: 'test_api_key' });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    mockFetch.mockReset();
    delete process.env.DEBUG_HOPBASE_CHAT_COMPLETION;
  });

  describe('params and debug configuration', () => {
    it('exports HopBase provider id', () => {
      expect(params.id).toBe(ModelProvider.HopBase);
    });

    it('toggles debug.chatCompletion via DEBUG_HOPBASE_CHAT_COMPLETION', () => {
      expect(params.debug?.chatCompletion?.()).toBe(false);
      process.env.DEBUG_HOPBASE_CHAT_COMPLETION = '1';
      expect(params.debug?.chatCompletion?.()).toBe(true);
    });
  });

  describe('routers', () => {
    it('routes Anthropic models to root base URL and OpenAI-compatible routes to /v1', () => {
      const routers = resolveRouters(undefined, 'claude-fable-5-2');
      const anthropicRouter = routers.find((r) => r.apiType === 'anthropic');
      const openaiRouter = routers.find((r) => r.apiType === 'openai');

      expect(anthropicRouter?.options.baseURL).toBe('https://api.hop-base.com');
      expect(anthropicRouter?.models).toContain('claude-fable-5-2');
      expect(openaiRouter?.options.baseURL).toBe('https://api.hop-base.com/v1');
    });

    it('matches gateway-specific DeepSeek and Grok model IDs dynamically', () => {
      const deepseekRouters = resolveRouters(undefined, 'deepseek-v4.1-flash-1017-sg');
      const deepseekRouter = deepseekRouters.find((r) => r.apiType === 'deepseek');
      expect(deepseekRouter?.models).toContain('deepseek-v4.1-flash-1017-sg');
      expect(deepseekRouter?.options.baseURL).toBe('https://api.hop-base.com/v1');

      const xaiRouters = resolveRouters(undefined, 'grok-4.7');
      const xaiRouter = xaiRouters.find((r) => r.apiType === 'xai');
      expect(xaiRouter?.models).toContain('grok-4.7');
      expect(xaiRouter?.options.baseURL).toBe('https://api.hop-base.com/v1');
    });

    it('normalizes custom baseURL with or without trailing /v1', () => {
      for (const customUrl of ['https://gateway.example.com', 'https://gateway.example.com/v1']) {
        const routers = resolveRouters(customUrl);
        expect(routers.find((r) => r.apiType === 'anthropic')?.options.baseURL).toBe(
          'https://gateway.example.com',
        );
        expect(routers.find((r) => r.apiType === 'deepseek')?.options.baseURL).toBe(
          'https://gateway.example.com/v1',
        );
        expect(routers.find((r) => r.apiType === 'openai')?.options.baseURL).toBe(
          'https://gateway.example.com/v1',
        );
      }
    });
  });

  describe('chat', () => {
    it('delegates chat requests through RouterRuntime', async () => {
      vi.spyOn(instance as any, 'runWithFallback').mockResolvedValue(new Response());

      const res = await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'deepseek-v4.1-flash-1017',
      });
      expect(res).toBeDefined();
    });
  });

  describe('models', () => {
    it('fetches key-scoped /v1/models, enriches from /api/v1/models/pricing, and filters video-only models', async () => {
      const spy = vi.spyOn(modelParse, 'processMultiProviderModelList').mockResolvedValueOnce([]);

      const mockClient = {
        baseURL: 'https://api.hop-base.com/v1',
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                capabilities: ['chat', 'reasoning'],
                context_window: 1_000_000,
                id: 'claude-sonnet-5-5',
                max_output_tokens: 128_000,
                object: 'model',
              },
              {
                id: 'deepseek-v4.1-flash-1017',
                object: 'model',
              },
              {
                capabilities: ['video_generation'],
                id: 'dreamina-seedance-2-5-260628',
                object: 'model',
              },
            ],
          }),
        },
      };

      mockFetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 0,
            data: [
              {
                models: [
                  {
                    cached_input: 0.1,
                    capabilities: ['chat', 'reasoning'],
                    category: 'chat',
                    context_window: 1_000_000,
                    id: 'claude-sonnet-5-5',
                    input: 2,
                    name: 'Claude Sonnet 5.5',
                    output: 10,
                    price_unit: 'token',
                  },
                  {
                    cached_input: 0.005_882,
                    capabilities: ['chat', 'reasoning'],
                    category: 'chat',
                    context_window: 1_000_000,
                    id: 'deepseek-v4.1-flash-1017',
                    input: 0.2941,
                    name: 'DeepSeek V4.1 Flash (1017)',
                    output: 1.176,
                    price_unit: 'token',
                  },
                  {
                    capabilities: ['video_generation'],
                    category: 'video',
                    id: 'dreamina-seedance-2-5-260628',
                    name: 'Seedance 2.5',
                    price_unit: 'token',
                  },
                ],
                platform: 'mixed',
              },
            ],
          }),
          { status: 200 },
        ),
      );

      await params.models!({ client: mockClient as any });

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.hop-base.com/api/v1/models/pricing',
        expect.objectContaining({
          headers: { Accept: 'application/json' },
        }),
      );

      expect(spy).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            contextWindowTokens: 1_000_000,
            displayName: 'Claude Sonnet 5.5',
            id: 'claude-sonnet-5-5',
            maxOutput: 128_000,
            pricing: { cachedInput: 0.1, input: 2, output: 10 },
            reasoning: true,
            type: 'chat',
          }),
          expect.objectContaining({
            contextWindowTokens: 1_000_000,
            displayName: 'DeepSeek V4.1 Flash (1017)',
            id: 'deepseek-v4.1-flash-1017',
            pricing: { cachedInput: 0.005_882, input: 0.2941, output: 1.176 },
            reasoning: true,
            type: 'chat',
          }),
        ],
        'hopbase',
      );
    });

    it('falls back cleanly to /v1/models entries when /api/v1/models/pricing fails', async () => {
      mockFetch.mockRejectedValueOnce(new Error('network unavailable'));

      const mockClient = {
        baseURL: 'https://custom-hopbase.example.com/v1',
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                capabilities: ['chat'],
                context_window: 128_000,
                display_name: 'GPT-6 Sol',
                id: 'gpt-6-sol',
                max_output_tokens: 32_768,
                object: 'model',
              },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            contextWindowTokens: 128_000,
            displayName: 'GPT-6 Sol',
            id: 'gpt-6-sol',
            maxOutput: 32_768,
          }),
        ]),
      );
    });
  });
});
