import { normalizeModelIdForCutoff as toCanonicalModelId } from 'model-bank/knowledgeCutoff';

export type ModelPromptFeature = 'inlineVisuals';

// A feature stays on for every model, future ones included, except the canonical vendor ids listed
// for it. Canonical ids let one entry cover every provider's spelling of the same model.
const blockedModels: Record<ModelPromptFeature, ReadonlySet<string>> = {
  inlineVisuals: new Set(['gemini-3.5-flash', 'gpt-5.4-nano']),
};

export const listBlockedModels = (feature: ModelPromptFeature): string[] => [
  ...blockedModels[feature],
];

export const isModelPromptFeatureEnabled = (feature: ModelPromptFeature, model: string) =>
  !blockedModels[feature].has(toCanonicalModelId(model));
