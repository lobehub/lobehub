export type ModelPromptFeature = 'inlineVisuals';

// A feature stays on for every model, future ones included, except the official vendor ids listed
// for it. Matching is exact: a third-party spelling of a listed model keeps the feature.
const blockedModels: Record<ModelPromptFeature, ReadonlySet<string>> = {
  inlineVisuals: new Set(['gemini-3.5-flash', 'gemini-3.8-flash', 'gpt-5.4-nano']),
};

export const listBlockedModels = (feature: ModelPromptFeature): string[] => [
  ...blockedModels[feature],
];

export const isModelPromptFeatureEnabled = (feature: ModelPromptFeature, model: string) =>
  !blockedModels[feature].has(model);
