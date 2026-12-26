import { describe, expect, it } from 'vitest';

import neuroroutersModels from '../aiModels/neurorouters';
import {
  getDefaultModelProviderList,
  isProviderDisableBrowserRequest,
  isProviderFetchOnClient,
} from './index';
import NeuroRouters from './neurorouters';

describe('NeuroRouters provider', () => {
  it('is registered in the default model provider list', () => {
    const provider = getDefaultModelProviderList().find((item) => item.id === 'neurorouters');

    expect(provider).toEqual(NeuroRouters);
  });

  it('checks the connection with a model it bundles', () => {
    expect(neuroroutersModels.map((model) => model.id)).toContain(NeuroRouters.checkModel);
  });

  it('keeps requests on the server instead of fetching directly from the browser', () => {
    expect(isProviderDisableBrowserRequest('neurorouters')).toBe(true);
    expect(
      isProviderFetchOnClient('neurorouters', {
        fetchOnClient: true,
        keyVaults: { apiKey: 'nr_test_key' },
      }),
    ).toBe(false);
  });

  it('does not mark gateway-served models as official', () => {
    expect(neuroroutersModels.filter((model) => 'isOfficial' in model)).toEqual([]);
  });

  it('bundles all 7 featured chat models with USD token pricing and token limits', () => {
    expect(neuroroutersModels).toHaveLength(7);

    for (const model of neuroroutersModels) {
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
