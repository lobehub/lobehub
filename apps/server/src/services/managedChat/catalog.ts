import { type AiProviderRuntimeState, ModelProvider, openaiChatModels } from 'model-bank';

import { getManagedChatModelIds } from '@/envs/managedChat';

export const MANAGED_CHAT_PROVIDER = ModelProvider.OpenAI;

export const getManagedChatCatalog = (): AiProviderRuntimeState => {
  const enabledAiModels = getManagedChatModelIds().map((id, sort) => {
    const card = openaiChatModels.find((model) => model.id === id);
    return {
      ...card,
      abilities: card?.abilities ?? {},
      enabled: true,
      id,
      providerId: MANAGED_CHAT_PROVIDER,
      sort,
      type: 'chat' as const,
      visible: true,
    };
  });
  const providers = enabledAiModels.length
    ? [{ id: MANAGED_CHAT_PROVIDER, name: 'OpenAI', source: 'builtin' as const }]
    : [];

  return {
    enabledAiModels,
    enabledAiProviders: providers,
    enabledChatAiProviders: providers,
    enabledImageAiProviders: [],
    enabledVideoAiProviders: [],
    runtimeConfig: {
      [MANAGED_CHAT_PROVIDER]: { config: {}, fetchOnClient: false, keyVaults: {}, settings: {} },
    },
  };
};
