import type { ModelProviderCard } from '../types';

/**
 * Embeddings only: AssetFeed has no chat models, so the connection check
 * (a chat request) is hidden and the model list is static.
 * @see https://assetfeed.com/models/embeddings
 */
const AssetFeed: ModelProviderCard = {
  apiKeyUrl: 'https://assetfeed.com/api-keys',
  chatModels: [],
  description: 'AssetFeed offers hosted text embedding models through an OpenAI-compatible API.',
  id: 'assetfeed',
  modelsUrl: 'https://assetfeed.com/models',
  name: 'AssetFeed',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.assetfeed.com/api/v1/models',
    },
    sdkType: 'openai',
    showAddNewModel: false,
    showChecker: false,
    showModelFetcher: false,
  },
  url: 'https://assetfeed.com',
};

export default AssetFeed;
