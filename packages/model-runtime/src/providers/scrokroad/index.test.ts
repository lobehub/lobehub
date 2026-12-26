// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { LobeScrokroadAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

// The shape of one entry of GET https://api.scrokroad.com/v1/models (values are examples).
const apiModel = (id: string, scrokroad?: Record<string, unknown>) => ({
  created: 1_796_940_429,
  display_name: `${id} (top-level name)`,
  id,
  object: 'model',
  owned_by: 'Example',
  ...(scrokroad ? { scrokroad } : {}),
});

const clientWith = (data: unknown) => ({ models: { list: vi.fn().mockResolvedValue({ data }) } });

describe('LobeScrokroadAI', () => {
  it('points at the Scrokroad API and registers as its own provider', () => {
    expect(params.baseURL).toBe('https://api.scrokroad.com/v1');
    expect(params.provider).toBe(ModelProvider.Scrokroad);
    expect(new LobeScrokroadAI({ apiKey: 'test_api_key' }).baseURL).toBe(
      'https://api.scrokroad.com/v1',
    );
  });

  it('turns debug logging on only through DEBUG_SCROKROAD_CHAT_COMPLETION', () => {
    delete process.env.DEBUG_SCROKROAD_CHAT_COMPLETION;
    expect(params.debug.chatCompletion()).toBe(false);
    process.env.DEBUG_SCROKROAD_CHAT_COMPLETION = '1';
    expect(params.debug.chatCompletion()).toBe(true);
    delete process.env.DEBUG_SCROKROAD_CHAT_COMPLETION;
  });

  describe('models', () => {
    it('maps the API metadata onto the card: name, context, max output, tools, reasoning, prices', async () => {
      const client = clientWith([
        apiModel('example-open-model-1', {
          context_window: 1_048_576,
          display_name: 'Example Open Model 1',
          max_output_tokens: 262_144,
          pricing: {
            cached_input_per_mtok_usd: '0.01',
            input_per_mtok_usd: '0.10',
            output_per_mtok_usd: '0.60',
          },
          supports_reasoning: true,
          supports_tools: true,
        }),
      ]);

      const [model] = await params.models!({ client: client as any });

      expect(client.models.list).toHaveBeenCalledTimes(1);
      expect(model).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'Example Open Model 1',
        functionCall: true,
        id: 'example-open-model-1',
        maxOutput: 262_144,
        reasoning: true,
      });
      const rates = Object.fromEntries(
        (model.pricing?.units ?? []).map((u: any) => [u.name, u.rate]),
      );
      expect(rates).toMatchObject({ textInput: 0.1, textInput_cacheRead: 0.01, textOutput: 0.6 });
    });

    it('keeps tools and reasoning off when the API says so, even for an id the keyword lists would match', async () => {
      const client = clientWith([
        apiModel('example-reasoning-tools-r1', {
          supports_reasoning: false,
          supports_tools: false,
        }),
      ]);

      const [model] = await params.models!({ client: client as any });

      expect(model.functionCall).toBe(false);
      expect(model.reasoning).toBe(false);
    });

    it('falls back to the top-level display_name and leaves prices out when the metadata is missing', async () => {
      const [model] = await params.models!({
        client: clientWith([apiModel('example-plain')]) as any,
      });

      expect(model.id).toBe('example-plain');
      expect(model.displayName).toBe('example-plain (top-level name)');
      expect(model.pricing).toBeUndefined();
    });

    it('ignores a price string that is not a number', async () => {
      const [model] = await params.models!({
        client: clientWith([
          apiModel('example-bad-price', { pricing: { input_per_mtok_usd: 'n/a' } }),
        ]) as any,
      });

      expect(model.pricing).toBeUndefined();
    });

    it('returns an empty list for an empty or missing data field', async () => {
      expect(await params.models!({ client: clientWith([]) as any })).toEqual([]);
      const noData = { models: { list: vi.fn().mockResolvedValue({}) } };
      expect(await params.models!({ client: noData as any })).toEqual([]);
    });
  });
});
