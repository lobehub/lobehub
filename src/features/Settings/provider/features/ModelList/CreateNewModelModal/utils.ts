import { isContextCachingModel } from '@lobechat/model-runtime/providers/anthropic/modelId';
import type { AiModelType, TTSVoice } from 'model-bank';
import {
  type AiModelReasoningEffortSettings,
  createReasoningEffortSettings,
  type ReasoningEffortLevel,
  supportsBedrockOneHourCache,
} from 'model-bank/aiModel';
import { ModelProvider } from 'model-bank/modelProvider';

/**
 * Model types selectable when creating or editing a custom model.
 *
 * `image` and `video` are intentionally excluded: generation relies on a model-bank
 * `parameters` schema that this form cannot edit yet, so custom image/video models end up
 * schema-less and break model switching on the generation pages.
 */
export const CUSTOM_MODEL_TYPES: AiModelType[] = [
  'chat',
  'embedding',
  'tts',
  'asr',
  'text2music',
  'realtime',
  'decision',
];

export const hasDuplicateModelId = (id: string | undefined, existingModelIds: string[]) => {
  const modelId = id?.trim();
  if (!modelId) return false;

  return existingModelIds.includes(modelId);
};

export const canConfigureContextCachingTTL = (
  provider: string | undefined,
  model: string | undefined,
  type: AiModelType | undefined,
  baseURL?: string | null,
): boolean => {
  if (type !== 'chat' || !model) return false;
  if (provider === ModelProvider.Bedrock) return supportsBedrockOneHourCache(model);
  if (provider !== ModelProvider.Anthropic || !model.startsWith('claude-')) return false;

  // The Anthropic runtime strips the SDK-managed path before checking for a custom endpoint.
  const endpoint = baseURL?.trim().replace(/\/v1(?:\/messages)?\/?$/, '');
  return (!endpoint || endpoint === 'https://api.anthropic.com') && isContextCachingModel(model);
};

/** Options of the default-voice select: `Kore · Firm`, or the bare name without a description. */
export const buildTTSVoiceOptions = (voices: TTSVoice[] | undefined) =>
  voices?.map((voice) => ({
    label: voice.description ? `${voice.displayName} · ${voice.description}` : voice.displayName,
    value: voice.id,
  })) ?? [];

/**
 * Rebuilds a custom model's effort control after its level checkboxes change.
 * Clearing every level removes the control; the chosen default is kept while
 * it is still offered, otherwise it is cleared and resolves at runtime.
 */
export const updateReasoningEffortLevels = (
  value: AiModelReasoningEffortSettings | undefined,
  levels: ReasoningEffortLevel[],
): AiModelReasoningEffortSettings | undefined => {
  if (levels.length === 0) return;

  const next = createReasoningEffortSettings(levels, {
    controlsThinking: value?.controlsThinking,
  });
  if (value?.default && next.levels.includes(value.default)) next.default = value.default;
  return next;
};

/** Sets or clears (`undefined`) the declared default level. */
export const setReasoningEffortDefault = (
  value: AiModelReasoningEffortSettings,
  level: ReasoningEffortLevel | undefined,
): AiModelReasoningEffortSettings => {
  const { default: _, ...rest } = value;
  return level ? { ...rest, default: level } : rest;
};

/** Sets whether the effort also switches thinking (`controlsThinking`). */
export const setReasoningEffortControlsThinking = (
  value: AiModelReasoningEffortSettings,
  controlsThinking: boolean,
): AiModelReasoningEffortSettings => {
  const { controlsThinking: _, ...rest } = value;
  return controlsThinking ? { ...rest, controlsThinking: true } : rest;
};
