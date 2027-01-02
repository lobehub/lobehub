// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import * as modelParse from '../../utils/modelParse';
import { LobeBrocodingAI, params } from './index';

testProvider({
  Runtime: LobeBrocodingAI,
  provider: ModelProvider.Brocoding,
  defaultBaseURL: 'https://brocod.ing/v1',
  chatDebugEnv: 'DEBUG_BROCODING_CHAT_COMPLETION',
  // A non-GPT model keeps the shared suite on the Chat Completions path
  // (`gpt-*` model ids are auto-routed to the Responses API).
  chatModel: 'claude-opus-5.5',
  invalidErrorType: 'InvalidProviderAPIKey',
  bizErrorType: 'ProviderBizError',
  test: {
    skipAPICall: true,
    skipErrorHandle: true,
  },
});

describe('LobeBrocodingAI - params', () => {
  it('should have correct baseURL and provider', () => {
    expect(params.baseURL).toBe('https://brocod.ing/v1');
    expect(params.provider).toBe(ModelProvider.Brocoding);
  });
});

describe('LobeBrocodingAI - models', () => {
  it('should read /v1/models and map the list on the brocoding provider id', async () => {
    const processSpy = vi
      .spyOn(modelParse, 'processMultiProviderModelList')
      .mockResolvedValueOnce([]);
    const modelList = [
      { id: 'claude-opus-5.5', object: 'model', owned_by: 'anthropic' },
      { id: 'gpt-6.2-sol', object: 'model', owned_by: 'openai' },
    ];
    const client = { models: { list: vi.fn().mockResolvedValue({ data: modelList }) } };

    await params.models!({ client } as any);

    expect(client.models.list).toHaveBeenCalledTimes(1);
    expect(processSpy).toHaveBeenCalledWith(modelList, 'brocoding');
  });

  it('should treat a response without a data array as an empty catalog', async () => {
    const processSpy = vi
      .spyOn(modelParse, 'processMultiProviderModelList')
      .mockResolvedValueOnce([]);
    const client = { models: { list: vi.fn().mockResolvedValue({}) } };

    await params.models!({ client } as any);

    expect(processSpy).toHaveBeenCalledWith([], 'brocoding');
  });
});
