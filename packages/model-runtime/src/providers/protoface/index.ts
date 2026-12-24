import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processModelList } from '../../utils/modelParse';

export const LobeProtofaceAI = createOpenAICompatibleRuntime({
  baseURL: 'https://llm.protoface.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_PROTOFACE_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const { data } = await client.models.list();
    return processModelList(data, {}, ModelProvider.Protoface);
  },
  provider: ModelProvider.Protoface,
});
