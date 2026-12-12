import type { ModelProviderCard } from '../types';

// ref: https://docs.openrelay.inc/docs/inference/models
// The inference host does not serve GET /v1/models, so the model list is the
// static one in aiModels/openrelay.ts and the fetch button is hidden.
const OpenRelay: ModelProviderCard = {
  apiKeyUrl: 'https://app.openrelay.inc',
  chatModels: [],
  checkModel: 'openrelay/gemma-4-31b',
  description:
    'OpenRelay serves Kimi, DeepSeek, GLM and Gemma models through an OpenAI-compatible API, billed per token from a prepaid balance.',
  id: 'openrelay',
  modelsUrl: 'https://docs.openrelay.inc/docs/inference/models',
  name: 'OpenRelay',
  settings: {
    disableBrowserRequest: true,
    sdkType: 'openai',
    showModelFetcher: false,
  },
  url: 'https://openrelay.inc',
};

export default OpenRelay;
