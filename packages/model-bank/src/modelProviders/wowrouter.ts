import { type ModelProviderCard } from '../types';

const WowRouter: ModelProviderCard = {
  chatModels: [],
  checkModel: 'deepseek/deepseek-v4.1-flash-free',
  description:
    'WowRouter is an OpenAI-compatible LLM router that serves many models, including free models, through a single API key and endpoint.',
  id: 'wowrouter',
  modelsUrl: 'https://wowrouter.org/docs',
  name: 'WowRouter',
  settings: {
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://wowrouter.org',
};

export default WowRouter;
