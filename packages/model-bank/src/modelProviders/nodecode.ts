import { type ModelProviderCard } from '../types';

const Nodecode: ModelProviderCard = {
  chatModels: [],
  checkModel: 'nodecode-cyber-v1',
  description:
    'Nodecode provides a zero-data-retention OpenAI-compatible API serving Cyber v1 (nodecode-cyber-v1, 1M context).',
  id: 'nodecode',
  modelsUrl: 'https://nodecode.ai/docs/cyber',
  name: 'Nodecode',
  settings: {
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://nodecode.ai/cyber',
};

export default Nodecode;
