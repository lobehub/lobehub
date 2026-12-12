// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeAtlaraAI, params } from './index';

testProvider({
  Runtime: LobeAtlaraAI,
  provider: ModelProvider.Atlara,
  defaultBaseURL: 'https://api.atlara.ai/v1',
  chatDebugEnv: 'DEBUG_ATLARA_CHAT_COMPLETION',
  chatModel: 'GLM-5.3',
  test: {
    skipAPICall: true,
  },
});

describe('LobeAtlaraAI - models', () => {
  const catalogue = {
    data: [
      {
        capabilities: ['chat', 'tool_use', 'reasoning'],
        context_window: 1_000_000,
        model_id: 'GLM-5.3',
        price_in_hosted: 0.624,
        price_out_hosted: 2.6,
      },
      {
        capabilities: ['chat', 'vision', 'tool_use'],
        context_window: 262_144,
        model_id: 'gemma4:26b',
      },
      { capabilities: ['image_generation'], model_id: 'sdxl-turbo' },
      { capabilities: ['embedding'], model_id: 'openai/text-embedding-3-small' },
      { capabilities: ['transcription'], model_id: 'whisper-1' },
      { capabilities: ['chat'], deprecated: true, model_id: 'old-model' },
    ],
  };

  const client = (ids: string[], baseURL = 'https://api.atlara.ai/v1') =>
    ({
      apiKey: 'test-key',
      baseURL,
      models: { list: vi.fn().mockResolvedValue({ data: ids.map((id) => ({ id })) }) },
    }) as any;

  beforeEach(() => {
    global.fetch = vi.fn().mockResolvedValue({ json: async () => catalogue, ok: true }) as any;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('keeps chat models and drops image, audio, embedding and deprecated models', async () => {
    const models = await params.models!({
      client: client([
        'GLM-5.3',
        'gemma4:26b',
        'sdxl-turbo',
        'openai/text-embedding-3-small',
        'whisper-1',
        'old-model',
      ]),
    });

    expect(global.fetch).toHaveBeenCalledWith('https://api.atlara.ai/v1/model-catalogue', {
      headers: { Accept: 'application/json' },
      method: 'GET',
    });
    expect(models.map((model) => model.id)).toEqual(['GLM-5.3', 'gemma4:26b']);
    expect(models.find((model) => model.id === 'GLM-5.3')).toMatchObject({
      contextWindowTokens: 1_000_000,
      functionCall: true,
      reasoning: true,
    });
    expect(models.find((model) => model.id === 'gemma4:26b')).toMatchObject({
      functionCall: true,
      vision: true,
    });
  });

  it('keeps ids the catalogue does not list', async () => {
    const models = await params.models!({ client: client(['GLM-5.3', 'new-model']) });

    expect(models.map((model) => model.id)).toEqual(['GLM-5.3', 'new-model']);
  });

  it('passes the account list through when the catalogue is unavailable', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('offline')) as any;

    const models = await params.models!({ client: client(['GLM-5.3', 'new-chat-model']) });

    expect(models.map((model) => model.id)).toEqual(['GLM-5.3', 'new-chat-model']);
  });

  it('reads the catalogue from a custom base URL without a trailing slash', async () => {
    await params.models!({ client: client(['GLM-5.3'], 'https://proxy.example.com/v1/') });

    expect(global.fetch).toHaveBeenCalledWith(
      'https://proxy.example.com/v1/model-catalogue',
      expect.any(Object),
    );
  });
});
