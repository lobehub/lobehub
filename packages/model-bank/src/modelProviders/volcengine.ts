import type { ModelProviderCard } from '../types';

// ref https://www.volcengine.com/docs/82379/1330310
const Doubao: ModelProviderCard = {
  chatModels: [],
  checkModel: 'doubao-seed-1.8',
  description:
    'ByteDance’s model service platform offers secure, feature-rich, cost-competitive model access plus end-to-end tooling for data, fine-tuning, inference, and evaluation.',
  id: 'volcengine',
  modelsUrl: 'https://www.volcengine.com/docs/82379/1330310',
  name: 'Volcengine',
  settings: {
    acceptDeploymentName: true,
    disableBrowserRequest: true, // CORS error
    proxyUrl: {
      placeholder: 'https://ark.cn-beijing.volces.com/api/v3',
    },
    responseAnimation: {
      speed: 2,
      text: 'smooth',
    },
    /**
     * These families return their reasoning as `encrypted_content`, which Ark needs back
     * unchanged on the next tool-call turn: without it the model silently loses its earlier
     * reasoning. Only our Responses path stores and replays that field.
     *
     * An `ep-…` endpoint id is left out on purpose. It says nothing about the model behind
     * it, and Ark does not serve fine-tuned or smart-routing endpoints through Responses. An
     * endpoint gets this path through a model whose id names the family and whose deployment
     * name is the endpoint, or through the provider's Responses switch.
     *
     * @see https://docs.volcengine.com/docs/ark/responses-api-deep-thinking
     * @see https://docs.volcengine.com/docs/ark/responses-api-migration
     */
    responsesApiModels: ['doubao-seed-', 'coze-'],
    sdkType: 'openai',
    showDeployName: true,
    showModelFetcher: false,
    supportResponsesApi: true,
  },
  url: 'https://www.volcengine.com/product/ark',
};

export default Doubao;
