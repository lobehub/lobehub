// @vitest-environment node
import { ModelProvider } from 'model-bank';
import type { Mock } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeOpenAICompatibleRuntime } from '../../core/BaseAI';
import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import { AgentRuntimeErrorType } from '../../types/error';
import { BF16_BASE_URL, LobeBF16AI } from './index';

vi.mock('../lobehub', () => ({
  LobeHubAI: class LobeHubAI {},
}));

const provider = ModelProvider.BF16;

testProvider({
  Runtime: LobeBF16AI,
  chatDebugEnv: 'DEBUG_BF16_CHAT_COMPLETION',
  chatModel: 'qwen/qwen4-35b-a3b-uncensored',
  defaultBaseURL: BF16_BASE_URL,
  provider,
});

vi.spyOn(console, 'error').mockImplementation(() => {});

describe('LobeBF16AI', () => {
  let instance: LobeOpenAICompatibleRuntime;

  beforeEach(() => {
    instance = new LobeBF16AI({ apiKey: 'test-bf16-key' });

    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
    vi.spyOn(instance['client'].models, 'list').mockResolvedValue({ data: [] } as any);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('registers LobeBF16AI in providerRuntimeMap under bf16', () => {
    expect(providerRuntimeMap.bf16).toBe(LobeBF16AI);
  });

  it('supports a custom proxy baseURL', () => {
    const custom = new LobeBF16AI({
      apiKey: 'test-bf16-key',
      baseURL: 'https://proxy.example.com/v1',
    });

    expect(custom.baseURL).toBe('https://proxy.example.com/v1');
  });

  it('throws InvalidProviderAPIKey when initialized without an API key', () => {
    expect(() => new LobeBF16AI({ apiKey: '' })).toThrow(
      expect.objectContaining({
        errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
      }),
    );
  });

  describe('chat and error mapping', () => {
    it('supports non-streaming chat requests with tool definitions', async () => {
      (instance['client'].chat.completions.create as Mock).mockResolvedValue({
        choices: [
          {
            finish_reason: 'stop',
            index: 0,
            message: { content: 'ok', role: 'assistant' },
          },
        ],
        created: 1_796_536_125,
        id: 'chatcmpl-test',
        model: 'qwen/qwen4-35b-a3b-uncensored',
        object: 'chat.completion',
      });

      const tools = [
        {
          function: {
            description: 'Get weather',
            name: 'get_weather',
            parameters: { properties: { city: { type: 'string' } }, type: 'object' },
          },
          type: 'function' as const,
        },
      ];

      const res = await instance.chat({
        messages: [{ content: 'Weather in Tokyo?', role: 'user' }],
        model: 'qwen/qwen4-35b-a3b-uncensored',
        stream: false,
        temperature: 0,
        tools,
      });

      expect(res).toBeInstanceOf(Response);
      expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'qwen/qwen4-35b-a3b-uncensored',
          stream: false,
          tools,
        }),
        expect.anything(),
      );
    });

    it('uses the shared error mapper for HTTP 413 RequestBodyTooLarge', async () => {
      (instance['client'].chat.completions.create as Mock).mockRejectedValue(
        Object.assign(new Error('Payload Too Large'), { status: 413 }),
      );

      await expect(
        instance.chat({
          messages: [{ content: 'hello', role: 'user' }],
          model: 'qwen/qwen4-35b-a3b-uncensored',
          temperature: 0,
        }),
      ).rejects.toMatchObject({
        errorType: AgentRuntimeErrorType.RequestBodyTooLarge,
        provider: ModelProvider.BF16,
      });
    });

    it('supports structured output via generateObject', async () => {
      (instance['client'].chat.completions.create as Mock).mockResolvedValue({
        choices: [
          {
            finish_reason: 'stop',
            index: 0,
            message: { content: '{"status":"ok"}', role: 'assistant' },
          },
        ],
      });

      const result = await instance.generateObject({
        messages: [{ content: 'Return status ok', role: 'user' }],
        model: 'qwen/qwen4-35b-a3b-uncensored',
        schema: {
          name: 'status_schema',
          schema: {
            properties: { status: { type: 'string' } },
            required: ['status'],
            type: 'object',
          },
        },
      });

      expect(result).toEqual({ status: 'ok' });
    });
  });

  describe('models', () => {
    it('maps live bf16.ai /v1/models payloads including routers, vision flags, and USD/1M pricing', async () => {
      (instance['client'].models.list as Mock).mockResolvedValue({
        data: [
          {
            bf16: {
              description: 'Smart Router (Balanced verification index & latency)',
              family: 'router',
            },
            context_length: 1_048_576,
            created: 1_793_491_200,
            id: 'bf16/auto',
            max_output_tokens: 65_536,
            modalities: { input: ['text', 'image'], output: ['text'] },
            name: 'Smart Router (Balanced verification index & latency)',
            supports_reasoning: true,
            supports_tools: true,
            supports_vision: true,
          },
          {
            bf16: {
              pricing_usd_per_1m: {
                cached_input: '0.02',
                input: '0.058',
                output: '0.34',
              },
            },
            context_length: 1_048_576,
            created: 1_796_536_125,
            description: 'Multimodal uncensored Qwen4 35B-A3B.',
            id: 'qwen/qwen4-35b-a3b-uncensored',
            max_output_tokens: 131_072,
            modalities: { input: ['text', 'image'], output: ['text'] },
            name: 'Qwen4 35B-A3B (Uncensored)',
            pricing: {
              completion: '0.00000034',
              input_cache_read: '0.00000002',
              prompt: '0.000000058',
            },
            supports_reasoning: true,
            supports_tools: true,
            supports_vision: true,
          },
          {
            bf16: {
              pricing_usd_per_1m: {
                cached_input: '0.25',
                input: '1.35',
                output: '4.20',
              },
            },
            context_length: 1_048_576,
            created: 1_794_506_642,
            description: 'Full-size uncensored GLM-5.3 flagship.',
            id: 'zai-org/glm-5.3-uncensored',
            max_output_tokens: 131_072,
            modalities: { input: ['text'], output: ['text'] },
            name: 'GLM-5.3 Flagship (Uncensored)',
            supports_reasoning: true,
            supports_tools: true,
            supports_vision: false,
          },
        ],
      });

      const list = await instance.models();
      expect(list).toHaveLength(3);

      const router = list.find((m) => m.id === 'bf16/auto');
      expect(router).toMatchObject({
        contextWindowTokens: 1_048_576,
        enabled: true,
        functionCall: true,
        id: 'bf16/auto',
        maxOutput: 65_536,
        reasoning: true,
        releasedAt: '2026-11-01',
        type: 'chat',
        vision: true,
      });
      expect(router?.pricing).toBeUndefined();

      const qwen = list.find((m) => m.id === 'qwen/qwen4-35b-a3b-uncensored');
      expect(qwen).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'Qwen4 35B-A3B (Uncensored)',
        enabled: true,
        functionCall: true,
        maxOutput: 131_072,
        pricing: {
          units: [
            { name: 'textInput', rate: 0.058, strategy: 'fixed', unit: 'millionTokens' },
            { name: 'textOutput', rate: 0.34, strategy: 'fixed', unit: 'millionTokens' },
            { name: 'textInput_cacheRead', rate: 0.02, strategy: 'fixed', unit: 'millionTokens' },
          ],
        },
        reasoning: true,
        releasedAt: '2026-12-06',
        type: 'chat',
        vision: true,
      });

      const glm = list.find((m) => m.id === 'zai-org/glm-5.3-uncensored');
      expect(glm).toMatchObject({
        enabled: true,
        functionCall: true,
        reasoning: true,
        type: 'chat',
        vision: false,
      });
    });

    it('falls back to per-token pricing when bf16.pricing_usd_per_1m is omitted', async () => {
      (instance['client'].models.list as Mock).mockResolvedValue({
        data: [
          {
            context_length: 1_048_576,
            id: 'bf16/deepseek-v4.1-flash-1017-exl3-2.5bpw',
            max_output_tokens: 65_536,
            pricing: {
              completion: '0.00000098',
              input_cache_read: '0.0000000441',
              prompt: '0.0000002548',
            },
          },
        ],
      });

      const [model] = await instance.models();
      expect(model.pricing).toEqual({
        units: [
          { name: 'textInput', rate: 0.2548, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textOutput', rate: 0.98, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textInput_cacheRead', rate: 0.0441, strategy: 'fixed', unit: 'millionTokens' },
        ],
      });
      expect(model.enabled).toBe(false);
    });

    it('preserves bundled bf16.ai limits, vision flag, and pricing for sparse model entries', async () => {
      (instance['client'].models.list as Mock).mockResolvedValue({
        data: [
          { id: 'deepseek/deepseek-v4.1-flash-uncensored' },
          { id: 'zai-org/glm-5.3-uncensored' },
        ],
      });

      const list = await instance.models();
      const deepseek = list.find((m) => m.id === 'deepseek/deepseek-v4.1-flash-uncensored');
      const glm = list.find((m) => m.id === 'zai-org/glm-5.3-uncensored');

      expect(deepseek).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'DeepSeek V4.1 Flash (Uncensored)',
        enabled: true,
        functionCall: true,
        maxOutput: 130_000,
        reasoning: true,
        releasedAt: '2026-11-12',
        vision: true,
      });
      expect(deepseek?.pricing?.units).toEqual(
        expect.arrayContaining([
          { name: 'textInput', rate: 0.26, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textOutput', rate: 1, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textInput_cacheRead', rate: 0.045, strategy: 'fixed', unit: 'millionTokens' },
        ]),
      );

      expect(glm).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'GLM-5.3 Flagship (Uncensored)',
        enabled: true,
        maxOutput: 131_072,
        vision: false,
      });
    });

    it('handles empty or malformed model-list entries gracefully', async () => {
      (instance['client'].models.list as Mock).mockResolvedValue({
        data: [null, {}, { id: '   ' }, { id: 'custom/new-chat-model', context_length: 262_144 }],
      });

      const list = await instance.models();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        contextWindowTokens: 262_144,
        enabled: false,
        id: 'custom/new-chat-model',
        type: 'chat',
      });
    });

    it('propagates errors when fetching models fails', async () => {
      (instance['client'].models.list as Mock).mockRejectedValue(
        Object.assign(new Error('Unauthorized'), { status: 401 }),
      );

      await expect(instance.models()).rejects.toThrow('Unauthorized');
    });
  });
});
