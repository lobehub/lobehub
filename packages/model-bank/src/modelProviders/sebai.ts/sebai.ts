import type { ModelProviderCard } from '../types';

const SebAI: ModelProviderCard = {
  chatModels: [],
  checkModel: 'seb-ai-s1',
  description: 'Seb AI is a free AI chat assistant with multiple models, including the balanced S1, rapid S2, code-focused Coder, and flagship S4.',
  id: 'sebai',
  modelsUrl: 'https://sebaioffical.lovable.app',
  name: 'Seb AI',
  settings: {
    proxyUrl: { placeholder: 'https://sebaioffical.lovable.app/api/sebaiapi' },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://sebaioffical.lovable.app',
};

export default SebAI;
