import {
  isDropMismatchedThinkingConfigurable,
  isPreserveThinkingConfigurable,
} from '@lobechat/mecha/preserveThinking';
import type { FormValues } from '@lobehub/ui/form';
import isEqual from 'fast-deep-equal';
import type {
  AiModelChatConfig,
  AiModelReasoningEffortSettings,
  AiProviderModelListItem,
  UpdateAiModelParams,
} from 'model-bank/aiModel';
import { AiModelSourceEnum, EDITABLE_MODEL_SETTINGS } from 'model-bank/aiModel';

const EDITABLE_ABILITIES = [
  'functionCall',
  'vision',
  'reasoning',
  'search',
  'imageOutput',
  'video',
] as const;

/**
 * The user's changed choices on replaying earlier reasoning, or `undefined` when there
 * is nothing to save: none was touched, or the edited model has no such choice.
 */
export const pickThinkingHistoryChanges = (
  values: FormValues,
  { model, provider }: { model: string; provider: string },
): Pick<AiModelChatConfig, 'dropMismatchedThinking' | 'preserveThinking'> | undefined => {
  if (values.type !== 'chat') return;

  const abilities = (values.abilities ?? {}) as { reasoning?: boolean };
  const settings = (values.settings ?? {}) as { extendParams?: string[] | null };
  const facts = {
    extendParams: settings.extendParams,
    model,
    provider,
    reasoning: abilities.reasoning,
  };
  const { dropMismatchedThinking, preserveThinking } = values;
  const changes = {
    ...(typeof dropMismatchedThinking === 'boolean' &&
      isDropMismatchedThinkingConfigurable(facts) && { dropMismatchedThinking }),
    ...(typeof preserveThinking === 'boolean' &&
      isPreserveThinkingConfigurable(facts) && { preserveThinking }),
  };

  return Object.keys(changes).length > 0 ? changes : undefined;
};

/**
 * Pick only the fields rendered by the model config form.
 *
 * base-ui `form.getValues()` returns every initial value, not just the registered fields
 * like antd `getFieldsValue()` did. The initial values are the merged model list item, so
 * they carry columns such as `config: null` (rejected by `UpdateAiModelSchema`, leaving the
 * confirm button spinning forever) and builtin-only settings that must not be persisted.
 */
export const pickModelConfigFormValues = (
  values: FormValues,
  {
    cardReasoningEffort,
    showDeployName,
  }: {
    /**
     * The builtin card's own `settings.reasoningEffort`, without the user's row
     * override. Returning to that spec should clear a saved override.
     */
    cardReasoningEffort?: AiModelReasoningEffortSettings;
    showDeployName?: boolean;
  } = {},
): UpdateAiModelParams => {
  const abilities = (values.abilities ?? {}) as Record<string, unknown>;
  const settings = (values.settings ?? {}) as Record<string, unknown>;
  const config = (values.config ?? {}) as Record<string, unknown>;
  const ttl = settings.contextCachingTTL;
  const reasoningEffort = settings.reasoningEffort as AiModelReasoningEffortSettings | undefined;
  // A builtin model's spec comes from its card. Persisting it when it equals the card
  // would pin the row to today's card and hide later card updates (levels, researched
  // defaults); a spec that differs is the user's override and must be kept.
  const keepReasoningEffort =
    values.source !== AiModelSourceEnum.Builtin || !isEqual(reasoningEffort, cardReasoningEffort);

  return {
    abilities: Object.fromEntries(
      EDITABLE_ABILITIES.map((key) => [key, abilities[key] ?? undefined]),
    ) as UpdateAiModelParams['abilities'],
    config: showDeployName
      ? { deploymentName: (config.deploymentName as string | undefined) ?? undefined }
      : undefined,
    contextWindowTokens: values.contextWindowTokens as number | null | undefined,
    displayName: values.displayName as string | null | undefined,
    settings: {
      contextCachingTTL: values.type === 'chat' && (ttl === '5m' || ttl === '1h') ? ttl : undefined,
      extendParams: (settings.extendParams ?? undefined) as NonNullable<
        UpdateAiModelParams['settings']
      >['extendParams'],
      reasoningEffort: keepReasoningEffort ? reasoningEffort : undefined,
      // Only a TTS model has a voice; switching the type away drops a leftover value.
      ttsVoice:
        values.type === 'tts'
          ? (settings.ttsVoice as string | undefined)?.trim() || undefined
          : undefined,
    },
    type: values.type as UpdateAiModelParams['type'],
  };
};

// In a workspace the visible definition can belong to another member. Only the
// editor uses the caller's saved cache duration, including an explicit reset to Auto.
export const getModelConfigInitialValues = (model?: AiProviderModelListItem) =>
  model?.workspaceCache
    ? {
        ...model,
        settings: { ...model.settings, contextCachingTTL: model.workspaceCache.contextCachingTTL },
      }
    : model;

/** Mark which settings to persist and omit unchanged columns from the merged model. */
export const pickModelConfigChanges = (
  previous: UpdateAiModelParams,
  next: UpdateAiModelParams,
  {
    workspaceAbilities,
    workspaceCache,
    workspaceHasMultipleRows,
    workspaceOverrides = [],
  }: Pick<
    AiProviderModelListItem,
    'workspaceAbilities' | 'workspaceCache' | 'workspaceHasMultipleRows' | 'workspaceOverrides'
  > = {},
  cacheDurationEditable = true,
): UpdateAiModelParams | undefined => {
  if (isEqual(previous, next)) return;
  // Other model editors keep the existing full definition save, including deployment aliases.
  if (!cacheDurationEditable) return next;

  // An existing caller definition must not be overwritten with another member's
  // displayed fields when the only edit is the duration.
  const contextCachingTTL = next.settings?.contextCachingTTL;
  const cacheDurationOnly = isEqual(
    { ...previous, settings: { ...previous.settings, contextCachingTTL } },
    next,
  );
  if (cacheDurationOnly && workspaceCache?.hasDefinition) {
    return { editedSettings: ['contextCachingTTL'], settings: { contextCachingTTL } };
  }

  // A caller row can appear while the form is open. Allow the server to seed
  // shared fields only if the caller still has no definition at write time.
  const canSeedWorkspace =
    workspaceCache ||
    workspaceAbilities ||
    workspaceHasMultipleRows ||
    workspaceOverrides.length > 0;
  const changes = {
    ...next,
    ...(cacheDurationOnly && canSeedWorkspace && { cacheDurationOnly: true }),
  };
  for (const key of Object.keys(next) as (keyof UpdateAiModelParams)[]) {
    if (!workspaceOverrides.includes(key) && isEqual(previous[key], next[key])) delete changes[key];
  }

  // Runtime capabilities come from the saved object as a whole. Keep inherited
  // catalog capabilities out of a sparse override when the user didn't edit them.
  if (workspaceAbilities && isEqual(previous.abilities, next.abilities)) {
    changes.abilities = workspaceAbilities;
  }

  if (next.settings) {
    const settings = next.settings;
    const changed = (key: keyof typeof settings) =>
      !isEqual(previous.settings?.[key], settings[key]);
    // A rename must not restore a stale duration, even if the workspace card
    // carries an override or the caller's row appeared after the form opened.
    const writableSettings = EDITABLE_MODEL_SETTINGS.filter(
      (key) => key !== 'contextCachingTTL' || changed(key),
    );
    // The visible row may belong to another member. Clear stale caller overrides for
    // fields the editor inherited, so they keep following future catalog changes.
    if (workspaceHasMultipleRows) {
      const overrides = { ...settings };
      for (const key of EDITABLE_MODEL_SETTINGS) {
        if (!changed(key) && !workspaceOverrides.includes(key)) delete overrides[key];
      }
      return {
        ...changes,
        abilities: changes.abilities ?? {},
        contextWindowTokens: changes.contextWindowTokens ?? null,
        displayName: changes.displayName ?? null,
        editedSettings: writableSettings,
        settings: overrides,
        type: next.type,
      };
    }

    // Reads can move a legacy effort out of extendParams. Write the pair together so
    // changing one cannot lose or revive that effort on the next read.
    const effortChanged = changed('extendParams') || changed('reasoningEffort');
    // Keep the full editable settings for older servers that replace the whole object.
    const editedSettings = writableSettings.filter(
      (key) =>
        workspaceOverrides.includes(key) ||
        (key === 'extendParams' || key === 'reasoningEffort' ? effortChanged : changed(key)),
    );
    if (editedSettings.length) {
      changes.editedSettings = editedSettings;
      changes.settings = settings;
    }
  }
  // Chat is the insert default. A duration edit must not restore a type changed in another tab.
  if (cacheDurationOnly && !canSeedWorkspace && next.type === 'chat') return changes;
  return { ...changes, type: next.type };
};
