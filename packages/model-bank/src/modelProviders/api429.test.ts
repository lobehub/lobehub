import { describe, expect, it } from 'vitest';

import api429Models from '../aiModels/api429';
import Api429 from './api429';
import {
  getDefaultModelProviderList,
  isProviderDisableBrowserRequest,
  isProviderFetchOnClient,
} from './index';

describe('API429 provider', () => {
  it('is registered in the default model provider list', () => {
    const provider = getDefaultModelProviderList().find((item) => item.id === 'api429');

    expect(provider).toEqual(Api429);
  });

  it('checks the connection with a model it bundles', () => {
    expect(api429Models.map((model) => model.id)).toContain(Api429.checkModel);
  });

  it('keeps requests on the server instead of fetching directly from the browser', () => {
    expect(isProviderDisableBrowserRequest('api429')).toBe(true);
    expect(
      isProviderFetchOnClient('api429', {
        fetchOnClient: true,
        keyVaults: { apiKey: 'sk-test-api429' },
      }),
    ).toBe(false);
  });

  it('does not mark gateway-served models as official', () => {
    expect(api429Models.filter((model) => 'isOfficial' in model)).toEqual([]);
  });

  it('bundles all 5 featured chat models with USD token pricing and token limits', () => {
    expect(api429Models).toHaveLength(5);

    for (const model of api429Models) {
      expect(model.type).toBe('chat');
      expect(model.contextWindowTokens).toBeGreaterThan(0);
      expect(model.maxOutput).toBeGreaterThan(0);
      expect(model.pricing?.currency).toBe('USD');
      expect(model.pricing?.units.map((u) => u.name)).toEqual(
        expect.arrayContaining(['textInput', 'textOutput']),
      );
    }
  });
});
