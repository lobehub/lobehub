import type {
  HeterogeneousAgentMode,
  HeterogeneousAgentModel,
  HeterogeneousReasoningEffort,
} from '@lobechat/types';
import { HETEROGENEOUS_AGENT_DEFAULT_SELECTION, parseModelTuple } from '@lobechat/types';

import { MODEL_LABELS } from './modelOptions';

const EFFORT_LABEL_KEYS = {
  [HETEROGENEOUS_AGENT_DEFAULT_SELECTION]: 'heteroAgent.modelSelector.default',
  high: 'heteroAgent.modelSelector.reasoning.high',
  low: 'heteroAgent.modelSelector.reasoning.low',
  max: 'heteroAgent.modelSelector.reasoning.max',
  medium: 'heteroAgent.modelSelector.reasoning.medium',
  none: 'heteroAgent.modelSelector.reasoning.none',
  persistent: 'heteroAgent.modelSelector.reasoning.persistent',
  ultra: 'heteroAgent.modelSelector.reasoning.ultra',
  xhigh: 'heteroAgent.modelSelector.reasoning.xhigh',
} as const satisfies Record<HeterogeneousReasoningEffort, string>;

/**
 * Codex renames the `low` effort to "Light" in its official app UI while the
 * CLI value stays `low`; Claude Code keeps the plain "Low" wording.
 */
const CODEX_EFFORT_LABEL_KEYS = {
  ...EFFORT_LABEL_KEYS,
  low: 'heteroAgent.modelSelector.reasoning.light',
} as const satisfies Record<HeterogeneousReasoningEffort, string>;

const MODE_LABEL_KEYS = {
  [HETEROGENEOUS_AGENT_DEFAULT_SELECTION]: 'heteroAgent.modelSelector.default',
  high: 'heteroAgent.modelSelector.mode.high',
  low: 'heteroAgent.modelSelector.mode.low',
  medium: 'heteroAgent.modelSelector.mode.medium',
  ultra: 'heteroAgent.modelSelector.mode.ultra',
} as const satisfies Record<HeterogeneousAgentMode, string>;

type EffortLabelKey =
  | (typeof CODEX_EFFORT_LABEL_KEYS)[HeterogeneousReasoningEffort]
  | (typeof EFFORT_LABEL_KEYS)[HeterogeneousReasoningEffort];

export const getEffortLabelKeys = (
  type: string | undefined,
): Record<HeterogeneousReasoningEffort, EffortLabelKey> =>
  type === 'codex' ? CODEX_EFFORT_LABEL_KEYS : EFFORT_LABEL_KEYS;

export const getModeLabelKey = (mode: HeterogeneousAgentMode) => MODE_LABEL_KEYS[mode];

/**
 * Menu description for a catalog option. Synthetic ids (deepseek-harness's
 * `[provider, model]` tuples) read better as `provider/model`; plain ids stay
 * untouched so other catalog providers keep their current copy.
 */
export const getModelOptionDescription = (model: string): string => {
  const tuple = parseModelTuple(model);
  return tuple ? `${tuple.providerId}/${tuple.modelId}` : model;
};

export const getModelLabel = (model: string, defaultLabel: string) => {
  if (model === HETEROGENEOUS_AGENT_DEFAULT_SELECTION) return defaultLabel;

  const aliasLabel = MODEL_LABELS[model];
  if (aliasLabel) return aliasLabel;

  const tuple = parseModelTuple(model);
  if (tuple) return tuple.modelId;

  const match = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)/.exec(model);
  if (!match) return model;

  const [, family, major, minor] = match;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}.${minor}`;
};

/**
 * The model the CLI runs when none is picked, named from the device catalog;
 * undefined when the catalog does not say.
 */
export const getDefaultModelName = (
  models: readonly HeterogeneousAgentModel[] | undefined,
  defaultLabel: string,
): string | undefined => {
  const entry = models?.find((model) => model.isDefault);
  return entry && (entry.label ?? getModelLabel(entry.id, defaultLabel));
};

/**
 * The two halves of the composer chip: the model (ellipsised when long) and
 * the reasoning effort (never truncated). Collapses to a single "Default
 * model" label when nothing is overridden so users can tell where to pick a
 * model.
 */
export interface TriggerLabel {
  secondaryText?: string;
  text: string;
}

export const getTriggerLabel = ({
  defaultModelLabel,
  defaultReasoningLabel,
  effort,
  effortLabel,
  model,
  modelLabel,
  routedEffort = false,
  routedModel = false,
}: {
  defaultModelLabel: string;
  defaultReasoningLabel: string;
  effort?: HeterogeneousReasoningEffort;
  effortLabel?: string;
  model: string;
  modelLabel: string;
  /** `defaultReasoningLabel` names the level Default routes to. */
  routedEffort?: boolean;
  /** `defaultModelLabel` names the model Default routes to. */
  routedModel?: boolean;
}): TriggerLabel => {
  const isDefaultModel = model === HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
  const resolvedModelLabel = isDefaultModel ? defaultModelLabel : modelLabel;
  if (!effort) return { text: resolvedModelLabel };

  const isDefaultEffort = effort === HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
  // Two bare "Default"s say nothing twice; named defaults are worth both halves.
  if (isDefaultModel && isDefaultEffort && !routedModel && !routedEffort) {
    return { text: defaultModelLabel };
  }

  return {
    secondaryText: isDefaultEffort ? defaultReasoningLabel : effortLabel,
    text: resolvedModelLabel,
  };
};
