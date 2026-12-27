import { type FormValues } from '@lobehub/ui/form';
import { ModelProvider } from 'model-bank/modelProvider';
import { useCallback, useState } from 'react';

import { aiModelSelectors, aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';

import { canConfigureContextCachingTTL } from '../CreateNewModelModal/utils';
import {
  getModelConfigInitialValues,
  pickModelConfigChanges,
  pickModelConfigFormValues,
  pickThinkingHistoryChanges,
} from './utils';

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
  // useForm keeps its opening values across list refreshes. Comparing against a
  // newer row would mistake untouched fields for edits.
  const [{ model, provider }] = useState(() => {
    const state = useAiInfraStore.getState();
    return { model: aiModelSelectors.getAiModelById(id)(state), provider: state.activeAiProvider };
  });

  return useCallback(
    async (values: FormValues) => {
      const state = useAiInfraStore.getState();
      if (!provider) return;
      if (provider !== state.activeAiProvider)
        throw new Error('The active provider changed. Reopen model settings to try again.');

      if (!preferencesOnly) {
        const builtinCard = state.builtinAiModelList.find(
          (item) => item.id === id && item.providerId === provider,
        );
        const pick = (source: FormValues) =>
          pickModelConfigFormValues(source, {
            cardReasoningEffort: builtinCard?.settings?.reasoningEffort,
            showDeployName,
          });
        const previous = pick({ ...getModelConfigInitialValues(model) });
        const next = pick(values);
        const baseURL = aiProviderSelectors.activeProviderConfig(state)?.keyVaults?.baseURL;
        const editable = canConfigureContextCachingTTL(provider, id, next.type, baseURL);
        // A hidden field can still be present in the form after an endpoint change.
        // Leave the caller's stored duration alone on a full definition save.
        if (
          !editable &&
          (provider === ModelProvider.Anthropic || provider === ModelProvider.Bedrock)
        ) {
          delete previous.settings?.contextCachingTTL;
          delete next.settings?.contextCachingTTL;
        }
        const data = pickModelConfigChanges(previous, next, model, editable);
        if (data) await state.updateAiModelsConfig(id, provider, data);
      }

      const thinkingHistory = pickThinkingHistoryChanges(values, { model: id, provider });
      // The modal shows the failure itself, so the store must not toast it as well.
      if (thinkingHistory)
        await state.updateModelReasoningConfig(id, provider, thinkingHistory, { silent: true });
    },
    [id, model, preferencesOnly, provider, showDeployName],
  );
};
