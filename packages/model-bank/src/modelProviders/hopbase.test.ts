import { describe, expect, it } from 'vitest';

import { ModelProvider } from '../const/modelProvider';
import HopBase from './hopbase';
import { DEFAULT_MODEL_PROVIDER_LIST, getProviderDisplayName, HopBaseProviderCard } from './index';

describe('HopBase provider card', () => {
  it('registers HopBase with expected gateway configuration', () => {
    expect(HopBase.id).toBe(ModelProvider.HopBase);
    expect(HopBase.name).toBe('HopBase');
    expect(HopBase.url).toBe('https://hop-base.com');
    expect(HopBase.modelsUrl).toBe('https://hop-base.com/models');
    expect(HopBase.apiKeyUrl).toBe('https://api.hop-base.com/login');
    expect(HopBase.chatModels).toEqual([]);
    expect(HopBase.settings.sdkType).toBe('router');
    expect(HopBase.settings.showModelFetcher).toBe(true);
    expect(HopBase.settings.supportResponsesApi).toBe(true);
    expect(HopBase.settings.proxyUrl).toEqual({ placeholder: 'https://api.hop-base.com' });
  });

  it('includes HopBase in DEFAULT_MODEL_PROVIDER_LIST and display name lookup', () => {
    expect(HopBaseProviderCard).toBe(HopBase);
    expect(DEFAULT_MODEL_PROVIDER_LIST).toContain(HopBase);
    expect(getProviderDisplayName('hopbase')).toBe('HopBase');
  });
});
