import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

/** What the field shows for one model, given the choice made in the open form. */
export const usePreserveThinkingField = (modelId: string, provider: string, value?: boolean) => {
  const useFetchAiModelReasoningConfig = useAiInfraStore((s) => s.useFetchAiModelReasoningConfig);
  const sync = useFetchAiModelReasoningConfig(modelId, provider);
  const saved = useAiInfraStore(aiModelSelectors.isModelPreserveThinkingEnabled(modelId, provider));

  // Until the saved choice arrives, `saved` is only the default.
  const loaded = useAiInfraStore(aiModelSelectors.isModelReasoningConfigLoaded(modelId, provider));

  return {
    checked: value ?? (loaded && saved),
    disabled: !loaded,
    // A failed refresh does not matter once a saved choice is there.
    loadError: loaded ? undefined : sync.error,
    retry: sync.revalidate,
    retrying: sync.isValidating,
  };
};
