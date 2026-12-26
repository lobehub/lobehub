import type { ModelProviderCard } from '../types';

export const SparkMaaSProviderCard: ModelProviderCard = {
  chatModels: [],
  checkModel: 'spark-x2.6-4b',
  description:
    'SparkMaaS provides API access to tokenspark’s Spark models for text generation, reasoning, and tool calling.',
  id: 'sparkmaas',
  modelsUrl: 'https://maas.xfyun.cn/modelSquare',
  name: 'SparkMaaS',
  settings: {
    disableBrowserRequest: true,
    sdkType: 'openai',
    showModelFetcher: false,
  },
  url: 'https://maas.xfyun.cn',
};
