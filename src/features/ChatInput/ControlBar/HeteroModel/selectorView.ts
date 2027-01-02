import type {
  CodexSpeedMode,
  HeterogeneousAgentModel,
  HeterogeneousProviderConfig,
  HeterogeneousReasoningEffort,
  HeterogeneousSpeedMode,
  HeterogeneousTopicPin,
  HeteroSelection,
  HeteroSelectorCapability,
} from '@lobechat/types';
import {
  findHeteroCatalogModel,
  getHeteroSelectorCapability,
  HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
} from '@lobechat/types';
import type { TFunction } from 'i18next';

import { findAntigravityVariant } from './antigravityModels';
import type { TriggerLabel } from './labels';
import {
  getDefaultModelName,
  getEffortLabelKeys,
  getModeLabelKey,
  getModelLabel,
  getTriggerLabel,
} from './labels';
import { getStaticModelOptions } from './modelOptions';

type Translate = TFunction<'chat'>;

export type ModelCapability = Required<Pick<HeteroSelectorCapability, 'model'>> &
  HeteroSelectorCapability;

export interface SelectorDimensionOption {
  desc?: string;
  disabled?: boolean;
  label: string;
  /** The Default option, labelled with the value it routes to instead of "Default". */
  routed?: boolean;
  value: string;
}

export interface SelectorDimension {
  current: string;
  key: 'mode' | 'model' | 'reasoning' | 'speed';
  label: string;
  options: SelectorDimensionOption[];
  /** Where the current value comes from: the Agent default or this topic. */
  source: string;
  valueLabel: string;
}

export interface SelectorView {
  ariaLabel: string;
  /** The "default model" option, naming the model it runs when the catalog says. */
  defaultModelOption: SelectorDimensionOption;
  dimensions: SelectorDimension[];
  isCatalogModel: boolean;
  isFastSpeed: boolean;
  /** Effective effort to carry over when a pick replaces a legacy model slug. */
  legacyEffort?: HeterogeneousReasoningEffort;
  model: string;
  /** Where the current model comes from; shown on the catalog model submenu too. */
  modelSource: string;
  speed: HeterogeneousSpeedMode;
  triggerLabel: TriggerLabel;
}

export type SelectorShape =
  | { capability: HeteroSelectorCapability; kind: 'menu' }
  | { capability: ModelCapability; kind: 'catalog' }
  | { kind: 'none' };

/**
 * Which of the three selector presentations a provider gets: nothing, the bare
 * catalog picker, or the multi-dimension menu. A catalog provider with no other
 * dimension has nothing to wrap, so it renders its picker directly.
 */
export const resolveSelectorShape = (
  provider: HeterogeneousProviderConfig | undefined,
  enabled: boolean,
  {
    member = false,
    modelLocked = false,
  }: {
    /** A Workspace member: the Agent-level mode is not theirs to change. */
    member?: boolean;
    /** The model shows but cannot change (see `buildSelectorView`). */
    modelLocked?: boolean;
  } = {},
): SelectorShape => {
  const fullCapability = getHeteroSelectorCapability(provider?.type);
  // Under API auth the model is the Agent's API binding and a pick here would be
  // ignored at run time; reasoning still follows that bound model.
  const apiBound = provider?.authMode === 'api';
  const capability =
    fullCapability && (apiBound || (member && fullCapability.mode))
      ? {
          ...fullCapability,
          ...(apiBound && { model: undefined }),
          ...(member && { mode: undefined }),
        }
      : fullCapability;
  const dimensions = Object.values(capability ?? {}).filter(Boolean);
  if (!provider || !enabled || !capability || dimensions.length === 0) {
    return { kind: 'none' };
  }

  const hasOtherDimensions = !!capability.effort || !!capability.mode || !!capability.speed;

  if (capability.model?.source === 'catalog' && !hasOtherDimensions && !modelLocked) {
    return { capability: { ...capability, model: capability.model }, kind: 'catalog' };
  }

  return { capability, kind: 'menu' };
};

/**
 * A dimension the newly picked model cannot serve would otherwise stay persisted
 * and be silently dropped by the CLI, leaving the menu claiming a setting the
 * run never used.
 */
export const resolveModelSwitchSelection = ({
  capability,
  effort,
  models,
  speed = HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
  value,
}: {
  capability: ModelCapability;
  effort?: HeterogeneousReasoningEffort;
  models?: HeterogeneousAgentModel[];
  speed?: HeterogeneousSpeedMode;
  value: string;
}): HeteroSelection => {
  const resetSpeed =
    (speed === 'fast' || speed === 'ultrafast') &&
    !!capability.speed &&
    !getSpeedModes(models, value).includes(speed);
  const resetEffort =
    !!effort &&
    effort !== HETEROGENEOUS_AGENT_DEFAULT_SELECTION &&
    !!capability.effort &&
    !capability.effort.levels(value, models).includes(effort);

  return {
    ...(resetEffort ? { effort: HETEROGENEOUS_AGENT_DEFAULT_SELECTION } : {}),
    model: value,
    ...(resetSpeed ? { speed: 'normal' as const } : {}),
  };
};

const getSpeedModes = (
  models: HeterogeneousAgentModel[] | undefined,
  model: string,
): CodexSpeedMode[] => findHeteroCatalogModel(models, model)?.speedModes ?? ['normal'];

export const buildSelectorView = ({
  capability,
  models,
  provider,
  t,
  modelLocked,
  topicPin,
  topicScoped = false,
}: {
  capability: HeteroSelectorCapability;
  /**
   * Why the model cannot change here (a Workspace Agent that fixes it). The
   * model then shows as a single disabled entry carrying this reason.
   */
  modelLocked?: string;
  models?: HeterogeneousAgentModel[];
  /** The effective config, with any topic pins already applied. */
  provider: HeterogeneousProviderConfig;
  t: Translate;
  /** The active topic's raw pins, used only to label each value's source. */
  topicPin?: HeterogeneousTopicPin;
  /** Whether a topic is active, so picks write to it instead of the Agent. */
  topicScoped?: boolean;
}): SelectorView => {
  // Under API auth the model is the bound one (`apiConfig.model`), not a CLI
  // selection; dependent options such as reasoning levels follow it even when
  // the model itself is not offered here.
  const configuredModel =
    (provider.authMode === 'api' ? provider.apiConfig?.model : undefined) ??
    capability.model?.resolve(provider) ??
    HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
  const variant =
    provider.type === 'antigravity' ? findAntigravityVariant(models, configuredModel) : undefined;
  const model = variant?.model.id ?? configuredModel;
  const catalogModel = variant?.model ?? models?.find(({ id }) => id === model);
  const configuredEffort = capability.effort?.resolve(provider);
  // ACP sets the model first, then applies an explicit tier only if the model offers it.
  // Until the device confirms the model, preserve the configured choice.
  const useModelEffort =
    provider.type === 'antigravity' &&
    catalogModel &&
    (!configuredEffort ||
      configuredEffort === HETEROGENEOUS_AGENT_DEFAULT_SELECTION ||
      !catalogModel.effortLevels?.includes(configuredEffort));
  const effort = useModelEffort
    ? (variant?.effort ?? HETEROGENEOUS_AGENT_DEFAULT_SELECTION)
    : configuredEffort;
  const mode = capability.mode?.resolve(provider);
  const speed = capability.speed?.resolve(provider) ?? HETEROGENEOUS_AGENT_DEFAULT_SELECTION;
  const isFastSpeed = speed === 'fast' || speed === 'ultrafast';

  const defaultLabel = t('heteroAgent.modelSelector.default');
  // "Default" shows what it routes to whenever the device catalog says so; the
  // "Default" wording moves to the description.
  const defaultOption = (name: string | undefined): SelectorDimensionOption =>
    name
      ? {
          desc: defaultLabel,
          label: name,
          routed: true,
          value: HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
        }
      : { label: defaultLabel, value: HETEROGENEOUS_AGENT_DEFAULT_SELECTION };
  const defaultModelName = getDefaultModelName(models, defaultLabel);
  const effectiveModel = catalogModel ?? findHeteroCatalogModel(models, model);
  const effortLabelKeys = getEffortLabelKeys(provider.type);
  const defaultEffortName = effectiveModel?.defaultEffort
    ? t(effortLabelKeys[effectiveModel.defaultEffort])
    : undefined;
  const modelLabel =
    catalogModel?.label ??
    (model === HETEROGENEOUS_AGENT_DEFAULT_SELECTION ? defaultModelName : undefined) ??
    getModelLabel(model, defaultLabel);
  const effortLabel = effort
    ? effort === HETEROGENEOUS_AGENT_DEFAULT_SELECTION
      ? (defaultEffortName ?? defaultLabel)
      : t(effortLabelKeys[effort])
    : undefined;
  const modeLabel = mode ? t(getModeLabelKey(mode)) : undefined;
  const isCatalogModel = capability.model?.source === 'catalog' && !modelLocked;
  const isModeOnly =
    !!capability.mode && !capability.model && !capability.effort && !capability.speed;

  const agentSource = t('heteroAgent.modelSelector.source.agent');
  const getSource = (pinned: boolean) => {
    if (!topicScoped) return agentSource;
    return t(
      pinned
        ? 'heteroAgent.modelSelector.source.topic'
        : 'heteroAgent.modelSelector.source.inherited',
    );
  };

  // A pin from another runtime or auth mode is ignored, so it is not the source.
  const modelSource = getSource(
    topicPin?.model !== undefined && topicPin.model === configuredModel,
  );

  const dimensions: SelectorDimension[] = [];

  if (capability.model && modelLocked) {
    dimensions.push({
      current: model,
      key: 'model',
      label: t('heteroAgent.modelSelector.model'),
      options: [{ desc: modelLocked, disabled: true, label: modelLabel, value: model }],
      source: modelLocked,
      valueLabel: modelLabel,
    });
  } else if (capability.model && !isCatalogModel) {
    const baseOptions: SelectorDimensionOption[] = [
      defaultOption(defaultModelName),
      ...getStaticModelOptions(provider.type),
    ];

    dimensions.push({
      current: model,
      key: 'model',
      label: t('heteroAgent.modelSelector.model'),
      source: modelSource,
      options: baseOptions.some((option) => option.value === model)
        ? baseOptions
        : [{ label: model, value: model }, ...baseOptions],
      valueLabel: modelLabel,
    });
  }

  if (capability.mode && mode) {
    dimensions.push({
      current: mode,
      key: 'mode',
      label: t('heteroAgent.modelSelector.mode.label'),
      source: agentSource,
      options: [
        { label: defaultLabel, value: HETEROGENEOUS_AGENT_DEFAULT_SELECTION },
        ...capability.mode.levels.map((level) => ({
          label: t(getModeLabelKey(level)),
          value: level,
        })),
      ],
      valueLabel: modeLabel ?? defaultLabel,
    });
  }

  if (capability.effort && effort) {
    const levels = capability.effort.levels(model, models ?? []);
    dimensions.push({
      current: effort,
      key: 'reasoning',
      label: t('heteroAgent.modelSelector.reasoning'),
      source: variant && useModelEffort ? modelSource : getSource(topicPin?.effort !== undefined),
      options: [
        defaultOption(defaultEffortName),
        ...levels.map((level) => ({
          label: t(effortLabelKeys[level]),
          value: level,
        })),
      ],
      valueLabel: effortLabel!,
    });
  }

  if (capability.speed) {
    const speedModes = getSpeedModes(models, model);
    const speedOptions: SelectorDimensionOption[] = speedModes.map((value) => ({
      desc: t(`heteroAgent.modelSelector.speed.${value}Desc`),
      label: t(`heteroAgent.modelSelector.speed.${value}`),
      value,
    }));
    if (speed !== 'default' && !speedModes.includes(speed)) {
      speedOptions.push({
        desc: t('heteroAgent.modelSelector.speed.unavailable'),
        disabled: true,
        label: t(`heteroAgent.modelSelector.speed.${speed}`),
        value: speed,
      });
    }
    dimensions.push({
      current: speed,
      key: 'speed',
      label: t('heteroAgent.modelSelector.speed'),
      // An explicit Normal overrides the CLI config; Default inherits it.
      source:
        speed !== 'default'
          ? getSource(topicPin?.speed !== undefined)
          : t('heteroAgent.modelSelector.source.cli'),
      options: [
        {
          desc: t('heteroAgent.modelSelector.speed.defaultDesc'),
          label: defaultLabel,
          value: HETEROGENEOUS_AGENT_DEFAULT_SELECTION,
        },
        ...speedOptions,
      ],
      valueLabel:
        speed === 'default' ? defaultLabel : t(`heteroAgent.modelSelector.speed.${speed}`),
    });
  }

  return {
    ariaLabel: isModeOnly
      ? t('heteroAgent.modelSelector.mode.ariaLabel', { mode: modeLabel ?? defaultLabel })
      : t('heteroAgent.modelSelector.ariaLabel', {
          model: modelLabel,
          reasoning: effortLabel ?? defaultLabel,
        }),
    defaultModelOption: defaultOption(defaultModelName),
    dimensions,
    isCatalogModel,
    isFastSpeed,
    legacyEffort: variant ? effort : undefined,
    model,
    speed,
    modelSource,
    triggerLabel: isModeOnly
      ? {
          text:
            mode === HETEROGENEOUS_AGENT_DEFAULT_SELECTION
              ? t('heteroAgent.modelSelector.defaultConfig')
              : (modeLabel ?? defaultLabel),
        }
      : getTriggerLabel({
          defaultModelLabel: defaultModelName ?? t('heteroAgent.modelSelector.defaultModel'),
          defaultReasoningLabel:
            defaultEffortName ?? t('heteroAgent.modelSelector.defaultReasoning'),
          routedEffort: !!defaultEffortName,
          routedModel: !!defaultModelName,
          effort,
          effortLabel,
          model,
          modelLabel,
        }),
  };
};
