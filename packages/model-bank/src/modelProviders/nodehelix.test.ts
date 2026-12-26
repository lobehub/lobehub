import { describe, expect, it } from 'vitest';

import nodehelixModels from '../aiModels/nodehelix';
import {
  getDefaultModelProviderList,
  isProviderDisableBrowserRequest,
  isProviderFetchOnClient,
} from './index';
import NodeHelix from './nodehelix';

describe('NodeHelix provider', () => {
  it('is registered in the default model provider list', () => {
    const provider = getDefaultModelProviderList().find((item) => item.id === 'nodehelix');

    expect(provider).toEqual(NodeHelix);
  });

  it('checks the connection with a model it bundles', () => {
    expect(nodehelixModels.map((model) => model.id)).toContain(NodeHelix.checkModel);
  });

  it('disables browser requests because the API does not allow cross-origin browser calls', () => {
    expect(isProviderDisableBrowserRequest('nodehelix')).toBe(true);
    expect(
      isProviderFetchOnClient('nodehelix', {
        fetchOnClient: true,
        keyVaults: { apiKey: 'nh_sk_test' },
      }),
    ).toBe(false);
  });

  it('does not mark gateway-served models as official', () => {
    expect(nodehelixModels.filter((model) => 'isOfficial' in model)).toEqual([]);
  });

  it('bundles all 12 active chat models with USD token pricing and token limits', () => {
    expect(nodehelixModels).toHaveLength(12);

    for (const model of nodehelixModels) {
      expect(model.type).toBe('chat');
      expect(model.contextWindowTokens).toBeGreaterThan(0);
      expect(model.maxOutput).toBe(32_768);
      expect(model.pricing?.currency).toBe('USD');
      expect(model.pricing?.units.map((u) => u.name)).toEqual(
        expect.arrayContaining(['textInput', 'textOutput', 'textInput_cacheRead']),
      );
    }
  });
});
