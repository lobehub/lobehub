// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { formatImpactRelayModel, LobeImpactRelayAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const sol = {
  capabilities: ['reasoning', 'vision', 'tools'],
  context_length: 872_000,
  display_name: 'GPT-6.2 Sol',
  id: 'gpt-6.2-sol',
  max_output_tokens: 128_000,
  object: 'model',
  owned_by: 'openai',
  pricing: {
    cache_write: 0.125,
    cached_input: 0.005,
    input: 0.1,
    output: 0.5,
    unit: 'usd_per_1m_tokens',
  },
};

describe('LobeImpactRelayAI', () => {
  it('uses the Impact Relay OpenAI-compatible endpoint', () => {
    const instance = new LobeImpactRelayAI({ apiKey: 'test_api_key' });

    expect(params.baseURL).toBe('https://api.impact-relay.com/v1');
    expect(params.provider).toBe(ModelProvider.ImpactRelay);
    expect(instance['client'].baseURL).toBe('https://api.impact-relay.com/v1');
  });

  it('keeps debug off unless the env flag is set', () => {
    delete process.env.DEBUG_IMPACTRELAY_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);

    process.env.DEBUG_IMPACTRELAY_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_IMPACTRELAY_CHAT_COMPLETION;
  });

  describe('formatImpactRelayModel', () => {
    it('maps limits, capabilities and prices from the model list', () => {
      expect(formatImpactRelayModel(sol)).toEqual({
        contextWindowTokens: 872_000,
        displayName: 'GPT-6.2 Sol',
        functionCall: true,
        id: 'gpt-6.2-sol',
        maxOutput: 128_000,
        pricing: { cachedInput: 0.005, input: 0.1, output: 0.5, writeCacheInput: 0.125 },
        reasoning: true,
        vision: true,
      });
    });

    it('marks a capability missing from a listed set as unsupported', () => {
      const model = formatImpactRelayModel({ capabilities: ['tools'], id: 'text-only' });

      expect(model.functionCall).toBe(true);
      expect(model.vision).toBe(false);
      expect(model.reasoning).toBe(false);
    });

    it('leaves capabilities undefined when the list carries none', () => {
      const model = formatImpactRelayModel({ id: 'bare-model' });

      expect(model.functionCall).toBeUndefined();
      expect(model.vision).toBeUndefined();
      expect(model.reasoning).toBeUndefined();
      expect(model.pricing).toBeUndefined();
    });
  });

  describe('models', () => {
    it('fetches /models and returns cards with the relay limits and prices', async () => {
      const client = {
        apiKey: 'test',
        baseURL: 'https://api.impact-relay.com/v1',
        models: { list: vi.fn().mockResolvedValue({ data: [sol] }) },
      };

      const models = await params.models({ client: client as any });

      expect(client.models.list).toHaveBeenCalled();
      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({
        contextWindowTokens: 872_000,
        displayName: 'GPT-6.2 Sol',
        functionCall: true,
        id: 'gpt-6.2-sol',
        maxOutput: 128_000,
        reasoning: true,
        vision: true,
      });
      expect(models[0].pricing?.units).toEqual(
        expect.arrayContaining([
          { name: 'textInput', rate: 0.1, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textOutput', rate: 0.5, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textInput_cacheRead', rate: 0.005, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textInput_cacheWrite', rate: 0.125, strategy: 'fixed', unit: 'millionTokens' },
        ]),
      );
    });

    it('returns an empty list when the response has no data', async () => {
      const client = { models: { list: vi.fn().mockResolvedValue({}) } };

      await expect(params.models({ client: client as any })).resolves.toEqual([]);
    });
  });
});
