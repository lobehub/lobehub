import type { ModelProviderCard } from '../types';

// ref: https://modelpop.dev/pricing
const ModelPop: ModelProviderCard = {
  apiKeyUrl: 'https://modelpop.dev',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash',
  description:
    'ModelPop AI is a unified pay-as-you-go multimodal AI API gateway offering frontier LLM, image, and video models under a single USD API key with automatic $0 refunds on failed media tasks.',
  id: 'modelpop',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://modelpop.dev/pricing',
  name: 'ModelPop AI',
  settings: {
    proxyUrl: {
      placeholder: 'https://modelpop.dev/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://modelpop.dev',
};

export default ModelPop;
