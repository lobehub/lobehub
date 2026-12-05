import type { AIEmbeddingModelCard } from '../types/aiModel';

// https://assetfeed.com/models/embeddings

const assetfeedEmbeddingModels: AIEmbeddingModelCard[] = [
  {
    description:
      'AssetFeed text embedding model. Output dimensions are 1024, 512 or 256. A request takes up to 64 inputs; queries are truncated at 512 tokens and documents at 1024 tokens.',
    displayName: 'AssetFeed Embed v1',
    enabled: true,
    id: 'assetfeed/assetfeed-embed-v1',
    maxDimension: 1024,
    type: 'embedding',
  },
];

export const allModels = [...assetfeedEmbeddingModels];

export default allModels;
