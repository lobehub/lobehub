// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeVoraAI, params } from './index';

testProvider({
  Runtime: LobeVoraAI,
  chatDebugEnv: 'DEBUG_VORA_CHAT_COMPLETION',
  chatModel: 'qwen4-35b-a3b',
  defaultBaseURL: 'https://api.voracompute.com/v1',
  provider: ModelProvider.Vora,
});

describe('LobeVoraAI - custom features', () => {
  let instance: InstanceType<typeof LobeVoraAI>;

  beforeEach(() => {
    instance = new LobeVoraAI({ apiKey: 'vora_sk_test' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('params export', () => {
    it('exports expected endpoint, provider id, and base64 image handling', () => {
      expect(params.provider).toBe(ModelProvider.Vora);
      expect(params.baseURL).toBe('https://api.voracompute.com/v1');
      expect(params.chatCompletion?.forceImageBase64).toBe(true);
      expect(params.models).toBeDefined();
    });

    it('toggles debug mode via DEBUG_VORA_CHAT_COMPLETION', () => {
      delete process.env.DEBUG_VORA_CHAT_COMPLETION;
      expect(params.debug?.chatCompletion()).toBe(false);

      process.env.DEBUG_VORA_CHAT_COMPLETION = '1';
      expect(params.debug?.chatCompletion()).toBe(true);
      delete process.env.DEBUG_VORA_CHAT_COMPLETION;
    });
  });

  describe('chat payload forwarding', () => {
    it('forwards reasoning_effort and model id to chat completions', async () => {
      await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'qwen4-35b-a3b',
        reasoning_effort: 'high',
        stream: true,
      });

      const calledPayload = (instance['client'].chat.completions.create as any).mock.calls[0][0];
      expect(calledPayload).toMatchObject({
        model: 'qwen4-35b-a3b',
        reasoning_effort: 'high',
        stream: true,
      });
    });
  });

  describe('models', () => {
    it('maps live chat models from /v1/models and filters pending or non-chat entries', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({
        data: [
          {
            capabilities: ['chat', 'streaming', 'tools', 'json', 'reasoning', 'vision'],
            context_window: 1_000_000,
            created: 1790812800,
            deployment: 'live',
            description: 'Multimodal MoE model for coding, agentic tasks and long documents.',
            id: 'qwen4-35b-a3b',
            max_output_tokens: 32_768,
            modalities: ['text', 'image'],
            name: 'Qwen4 35B-A3B',
            reasoning: {
              default_effort: 'high',
              supported: true,
              supported_efforts: ['off', 'low', 'high', 'xhigh'],
            },
            type: 'chat',
          },
          {
            capabilities: ['chat', 'streaming', 'tools', 'json', 'reasoning', 'vision'],
            context_window: 1_048_576,
            created: 1790812800,
            deployment: 'live',
            description: 'Write and review code, interpret screenshots and call tools.',
            id: 'muse-glimmer-1.5-30b',
            max_output_tokens: 32_768,
            modalities: ['text', 'image'],
            name: 'Muse Glimmer 1.5 30B',
            reasoning: {
              default_effort: 'high',
              supported: true,
              supported_efforts: ['low', 'medium', 'high', 'xhigh'],
            },
            type: 'chat',
          },
          {
            deployment: 'pending',
            id: 'future-model',
            name: 'Future Model',
            type: 'chat',
          },
          {
            deployment: 'live',
            id: 'glide-9b',
            name: 'GLiDE 9B',
            type: 'decision',
          },
        ],
      } as any);

      const models = await instance.models();

      expect(models).toHaveLength(2);
      expect(models[0]).toMatchObject({
        contextWindowTokens: 1_000_000,
        displayName: 'Qwen4 35B-A3B',
        functionCall: true,
        id: 'qwen4-35b-a3b',
        maxOutput: 32_768,
        reasoning: true,
        // The API lists `off`, which LobeHub shows and sends as `none`.
        settings: {
          reasoningEffort: { default: 'high', levels: ['none', 'low', 'high', 'xhigh'] },
        },
        type: 'chat',
        vision: true,
      });
      expect(models[1]).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'Muse Glimmer 1.5 30B',
        id: 'muse-glimmer-1.5-30b',
        settings: {
          reasoningEffort: { default: 'high', levels: ['low', 'medium', 'high', 'xhigh'] },
        },
        type: 'chat',
      });
    });

    it('returns an empty list when /v1/models returns no data array', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({ data: [] } as any);

      const models = await instance.models();
      expect(models).toEqual([]);
    });
  });
});
