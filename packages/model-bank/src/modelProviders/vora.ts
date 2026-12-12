import type { ModelProviderCard } from '../types';

/**
 * Vora Compute — European AI inference API running open-weight models on GPUs
 * in the European Union with zero API prompt retention and flat-rate unlimited
 * token subscription plans.
 *
 * ref: https://inference.voracompute.com/docs/models
 */
const Vora: ModelProviderCard = {
  apiKeyUrl: 'https://inference.voracompute.com/console/keys',
  chatModels: [],
  checkModel: 'qwen4-35b-a3b',
  description:
    'Vora Compute is a European AI inference API running open-weight models on GPUs in the European Union with zero API prompt retention and flat-rate unlimited token plans.',
  id: 'vora',
  modelsUrl: 'https://inference.voracompute.com/docs/models',
  name: 'Vora Compute',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.voracompute.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://voracompute.com/inference',
};

export default Vora;
