import { describe, expect, it } from 'vitest';

import { LOBE_DEFAULT_MODEL_LIST } from '../aiModels';
import { ModelProvider } from '../const/modelProvider';
import ImpactRelayProvider from './impactrelay';
import { DEFAULT_MODEL_PROVIDER_LIST } from './index';

describe('ImpactRelayProvider', () => {
  it('is registered as an OpenAI-compatible provider that fetches its model list', () => {
    expect(DEFAULT_MODEL_PROVIDER_LIST).toContain(ImpactRelayProvider);
    expect(ImpactRelayProvider).toMatchObject({
      id: ModelProvider.ImpactRelay,
      name: 'Impact Relay',
      settings: {
        proxyUrl: { placeholder: 'https://api.impact-relay.com/v1' },
        sdkType: 'openai',
        showModelFetcher: true,
      },
    });
  });

  it('ships the flagship models enabled by default', () => {
    const ids = LOBE_DEFAULT_MODEL_LIST.filter(
      (model) => model.providerId === ModelProvider.ImpactRelay && model.enabled,
    ).map((model) => model.id);

    expect(ids).toEqual([
      'gpt-6.2-sol',
      'claude-fable-5-2',
      'gemini-4-carbon',
      'claude-opus-5-5',
      'claude-sonnet-5-5',
    ]);
    expect(ids).toContain(ImpactRelayProvider.checkModel);
  });
});
