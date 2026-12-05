import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

// Embeddings only: the OpenAI SDK appends `/embeddings` to this base URL.
export const params = {
  baseURL: 'https://api.assetfeed.com/api/v1/models',
  provider: ModelProvider.AssetFeed,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeAssetFeedAI = createOpenAICompatibleRuntime(params);
