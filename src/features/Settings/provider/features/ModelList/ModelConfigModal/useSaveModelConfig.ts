import { type FormValues } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import { useCallback } from 'react';

import { aiModelSelectors, useAiInfraStore } from '@/store/aiInfra';

import { pickModelConfigFormValues, pickPreserveThinkingChange } from './utils';

interface SaveModelConfigOptions {
  /** Save only the user's own settings, for a model whose definition they cannot edit. */
  preferencesOnly?: boolean;
  showDeployName?: boolean;
}

/** Saves the model config form, each part only when it changed; throws when a save fails. */
export const useSaveModelConfig = (
  id: string,
  { preferencesOnly, showDeployName }: SaveModelConfigOptions = {},
) => {
  const [provider, updateAiModelsConfig, updateModelReasoningConfig] = useAiInfraStore((s) => [
    s.activeAiProvider,
    s.updateAiModelsConfig,
    s.updateModelReasoningConfig,
  ]);

  return useCallback(
    async (values: FormValues) => {
      if (!provider) return;

      if (!preferencesOnly) {
        const state = useAiInfraStore.getState();
        const builtinCard = state.builtinAiModelList.find(
          (item) => item.id === id && item.providerId === provider,
        );
        const pick = (source: FormValues) =>
          pickModelConfigFormValues(source, {
            cardReasoningEffort: builtinCard?.settings?.reasoningEffort,
            showDeployName,
          });
        const data = pick(values);
        // Saving an untouched definition would pin the model to today's card, and in
        // a workspace rewrite the shared row over a personal setting.
        if (!isEqual(data, pick({ ...aiModelSelectors.getAiModelById(id)(state) })))
          await updateAiModelsConfig(id, provider, data);
      }

      const preserveThinking = pickPreserveThinkingChange(values, { model: id, provider });
      // The modal shows the failure itself, so the store must not toast it as well.
      if (preserveThinking !== undefined)
        await updateModelReasoningConfig(id, provider, { preserveThinking }, { silent: true });
    },
    [
      id,
      preferencesOnly,
      provider,
      showDeployName,
      updateAiModelsConfig,
      updateModelReasoningConfig,
    ],
  );
};
