import { describe, expect, it } from 'vitest';

import { LOBE_DEFAULT_MODEL_LIST } from '../aiModels';
import { ModelProvider } from '../const/modelProvider';
import AssetFeedProvider from './assetfeed';
import { DEFAULT_MODEL_PROVIDER_LIST } from './index';

describe('AssetFeedProvider', () => {
  it('is registered as an embeddings-only provider', () => {
    expect(DEFAULT_MODEL_PROVIDER_LIST).toContain(AssetFeedProvider);
    expect(AssetFeedProvider).toMatchObject({
      id: ModelProvider.AssetFeed,
      settings: { showChecker: false, showModelFetcher: false },
    });

    const models = LOBE_DEFAULT_MODEL_LIST.filter((m) => m.providerId === ModelProvider.AssetFeed);
    expect(models.map((m) => [m.id, m.type])).toEqual([
      ['assetfeed/assetfeed-embed-v1', 'embedding'],
    ]);
  });
});
