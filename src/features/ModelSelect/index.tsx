import {
  Button,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the ability tags inside the closed trigger are rendered by ModelItemRender (TAG_CLASSNAME) through the Select's value slot; no prop reaches them
  createStaticStyles,
  Flexbox,
  Select,
  type SelectProps,
  Switch,
  Tag,
  Text,
  toast,
  Tooltip,
  TooltipGroup,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type ReactNode } from 'react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { ModelIcon } from '@/components/LobeIcons';
import { ModelItemRender, ProviderItemRender, TAG_CLASSNAME } from '@/components/ModelSelect';
import { ICON_SIZE } from '@/const/iconSize';
import { aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';
import { sx } from '@/styles/sx';
import { type EnabledProviderWithModels } from '@/types/aiProvider';
import { filterHiddenModels } from '@/utils/filterHiddenModels';

import { resolveEnableTargetProviderId, resolveStaleModelState } from './resolveStaleModelState';

/**
 * Marks the stale-status Tag so the popup can hide it — inside the open list the
 * status is conveyed by the enable toggle (notEnabled) or the remedy row
 * (redirected), while the closed trigger keeps showing the Tag.
 */
const STALE_TAG_CLASSNAME = 'lobe-model-select-stale-tag';

/**
 * Marks the stale-model option row so the popup can hide the Select's built-in
 * selected-item check on it — the row already sits under the "Current selection"
 * group and (for notEnabled) renders an enable Switch, so the extra check reads
 * as contradictory and steals the row's right edge.
 */
const STALE_OPTION_CLASSNAME = 'lobe-model-select-stale-option';

/** Stable hook on every option's ItemIndicator so CSS can target it. */
const ITEM_INDICATOR_CLASSNAME = 'lobe-model-select-item-indicator';

/**
 * Sentinel option value for the redirected-model remedy row ("update to
 * successor"). Intercepted in onChange so selecting it triggers the remedy
 * instead of a value change.
 */
const STALE_ACTION_VALUE = '__lobe_model_select_stale_action__';

const fallbackStyles = createStaticStyles(({ css }) => ({
  select: css`
    /* The base-ui Select applies className to the trigger root while the popup is
     * portaled away, so scoping directly under this class hides the popup-only
     * ability tags from the closed trigger without touching the list. */
    .${TAG_CLASSNAME} {
      display: none;
    }
  `,
}));

const styles = stylex.create({
  // The stale-option row hides the Select's built-in selected-item check.
  itemIndicator: {
    // Literal STALE_OPTION_CLASSNAME: StyleX keys must be static.
    display: { 'default': null, ':is(.lobe-model-select-stale-option *)': 'none' },
  },
  popup: {
    width: 'max(360px, var(--anchor-width))',
  },
  // StyleX outranks the Tag's own display rule, which the emotion original needed !important for.
  popupStaleTag: {
    display: 'none',
  },
  staleHint: {
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'normal',
  },
});

interface ModelOption {
  abilities?: Record<string, boolean>;
  id: string;
  label: ReactNode;
  provider: string;
  value: string;
}

interface ModelSelectProps extends Pick<
  SelectProps,
  | 'allowClear'
  | 'disabled'
  | 'labelRender'
  | 'loading'
  | 'placeholder'
  | 'size'
  | 'style'
  | 'variant'
> {
  defaultValue?: { model: string; provider?: string };
  initialWidth?: boolean;
  modelType?: 'asr' | 'chat' | 'embedding';
  onChange?: (props: { model: string; provider: string }) => void;
  /** Fired when the selection is cleared via `allowClear`. */
  onClear?: () => void;
  popupWidth?: number;
  /** Restrict selection to these provider ids. */
  providerIds?: string[];
  requiredAbilities?: (keyof EnabledProviderWithModels['children'][number]['abilities'])[];
  showAbility?: boolean;
  /** `undefined` renders the empty state (`placeholder`) instead of a selection. */
  value?: { model: string; provider?: string };
}

const ModelSelect = memo<ModelSelectProps>(
  ({
    value,
    onChange,
    onClear,
    allowClear,
    placeholder,
    showAbility: _showAbility = true,
    requiredAbilities,
    loading,
    disabled,
    labelRender,
    size,
    style,
    variant,
    initialWidth = false,
    popupWidth,
    modelType = 'chat',
    providerIds,
  }) => {
    const { t } = useTranslation('components');
    const [enabling, setEnabling] = useState(false);
    const fullEnabledList = useAiInfraStore((s) =>
      modelType === 'embedding'
        ? aiProviderSelectors.enabledEmbeddingModelList(s)
        : modelType === 'asr'
          ? aiProviderSelectors.enabledAsrModelList(s)
          : s.enabledChatModelList || [],
    );
    const enabledList = useMemo(() => {
      if (!providerIds) return fullEnabledList;
      const allowedProviderIds = new Set(providerIds);
      return fullEnabledList.filter((provider) => allowedProviderIds.has(provider.id));
    }, [fullEnabledList, providerIds]);
    // Models a business policy leaves out (e.g. ones above the tier a workspace
    // admin allows this member) are not offered; a saved selection of one shows
    // as `restricted` instead of its raw id or a "removed" warning.
    const { isModelHidden } = useBusinessModelListGuard();
    const selectableList = useMemo(
      () => (modelType === 'chat' ? filterHiddenModels(enabledList, isModelHidden) : enabledList),
      [enabledList, isModelHidden, modelType],
    );
    const builtinAiModelList = useAiInfraStore((s) => s.builtinAiModelList);
    const modelRedirects = useAiInfraStore((s) => s.modelRedirects);
    const enabledAiProviders = useAiInfraStore((s) => s.enabledAiProviders);
    const isInitAiProviderRuntimeState = useAiInfraStore((s) => s.isInitAiProviderRuntimeState);
    const toggleProviderModelEnabled = useAiInfraStore((s) => s.toggleProviderModelEnabled);
    const toggleProviderEnabled = useAiInfraStore((s) => s.toggleProviderEnabled);

    const options = useMemo<SelectProps['options']>(() => {
      const getChatModels = (provider: EnabledProviderWithModels) => {
        const models =
          requiredAbilities && requiredAbilities.length > 0
            ? provider.children.filter((model) =>
                requiredAbilities.every((ability) => Boolean(model.abilities?.[ability])),
              )
            : provider.children;

        return models.map((model) => ({
          ...model,
          label: (
            <ModelItemRender
              {...model}
              {...model.abilities}
              provider={provider.id}
              showInfoTag={false}
            />
          ),
          provider: provider.id,
          title: model.displayName || model.id,
          value: `${provider.id}/${model.id}`,
        }));
      };

      if (selectableList.length === 1) {
        const provider = selectableList[0];

        return getChatModels(provider);
      }

      return selectableList
        .map((provider) => {
          const opts = getChatModels(provider);
          if (opts.length === 0) return undefined;

          return {
            label: (
              <ProviderItemRender
                logo={provider.logo}
                name={provider.name}
                provider={provider.id}
                source={provider.source}
              />
            ),
            options: opts,
          };
        })
        .filter(Boolean) as SelectProps['options'];
    }, [requiredAbilities, selectableList]);

    const staleState = useMemo(() => {
      // Before the runtime state hydrates, the store lists are empty and any valid
      // persisted value would resolve to `removed` — treat pre-init as unknown so the
      // first paint never flashes an "Unavailable" warning.
      if (!isInitAiProviderRuntimeState) return;

      return resolveStaleModelState(value, {
        builtinAiModelList,
        enabledList,
        isModelHidden: modelType === 'chat' ? isModelHidden : undefined,
        modelRedirects,
        modelType,
      });
    }, [
      builtinAiModelList,
      enabledList,
      isInitAiProviderRuntimeState,
      isModelHidden,
      modelRedirects,
      modelType,
      value,
    ]);

    const handleEnable = useCallback(async () => {
      // Prefer the provider the selection is persisted under so every surface
      // referencing `${provider}/${model}` recovers at once; the builtin-bank
      // provider is only a fallback for a persisted provider that no longer exists.
      const providerId = resolveEnableTargetProviderId(value, {
        enabledAiProviders,
        enabledList,
        metaProviderId: staleState?.meta?.providerId,
      });
      if (!providerId || !value) return;

      setEnabling(true);
      try {
        // Enabling only the model row is a silent no-op when the owning provider is
        // disabled — the picker keeps building options from enabled providers. Enable
        // the provider first so the remedy actually makes the selection resolvable
        // (idempotent when the provider is enabled but absent from this typed list).
        if (!enabledList.some((provider) => provider.id === providerId)) {
          await toggleProviderEnabled(providerId, true);
        }
        await toggleProviderModelEnabled({
          enabled: true,
          id: value.model,
          providerId,
          type: modelType,
        });
        // Realign the selection when it pointed at a different provider, so the now
        // enabled model resolves as a valid option instead of staying stale.
        if (providerId !== value.provider) onChange?.({ model: value.model, provider: providerId });
      } catch {
        toast.error(t('ModelSelect.staleModel.notEnabled.actionFailed'));
      } finally {
        setEnabling(false);
      }
    }, [
      enabledAiProviders,
      enabledList,
      modelType,
      onChange,
      staleState,
      t,
      toggleProviderEnabled,
      toggleProviderModelEnabled,
      value,
    ]);

    const finalOptions = useMemo<SelectProps['options']>(() => {
      if (!staleState || !value) return options;

      const { meta, status } = staleState;
      const successorName = staleState.successor?.displayName || staleState.successorId;

      // The trigger renders the selected option's `label`, so the enable Switch and
      // the hint stay out of it: a <button> inside the trigger <button> is invalid
      // HTML. They live on `popupLabel`, which only `optionRender` reads.
      const renderStaleLabel = (withPopupExtras: boolean) => (
        <Flexbox gap={4} style={{ width: '100%' }}>
          <Flexbox horizontal align={'center'} gap={8}>
            <ModelIcon model={value.model} size={ICON_SIZE.xl} />
            <Text ellipsis style={{ fontSize: 14 }}>
              {meta?.displayName || value.model}
            </Text>
            <Tooltip title={t(`ModelSelect.staleModel.${status}.tooltip`, { successorName })}>
              <Tag
                color={status === 'removed' || status === 'restricted' ? 'warning' : undefined}
                size={'small'}
                style={{ cursor: 'default', flex: 'none' }}
                className={
                  sx(withPopupExtras && styles.popupStaleTag, STALE_TAG_CLASSNAME).className
                }
              >
                {t(`ModelSelect.staleModel.${status}.tag`)}
              </Tag>
            </Tooltip>
            {withPopupExtras && status === 'notEnabled' && (
              <>
                <span style={{ flex: 1 }} />
                {/* The wrapper re-enables pointer events (the disabled option row
                 * suppresses them) and stops propagation so toggling never counts
                 * as selecting the row. */}
                <span
                  style={{ flex: 'none', pointerEvents: 'auto' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                  }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                  }}
                >
                  <Switch
                    aria-label={t('ModelSelect.staleModel.notEnabled.action')}
                    checked={false}
                    loading={enabling}
                    size={'small'}
                    onChange={() => {
                      void handleEnable();
                    }}
                  />
                </span>
              </>
            )}
          </Flexbox>
          {withPopupExtras && (
            <span {...stylex.props(styles.staleHint)}>
              {t(`ModelSelect.staleModel.${status}.hint`, { successorName })}
            </span>
          )}
        </Flexbox>
      );

      const currentOption = {
        __stale: true,
        className: STALE_OPTION_CLASSNAME,
        disabled: true,
        label: renderStaleLabel(false),
        popupLabel: renderStaleLabel(true),
        value: `${value.provider}/${value.model}`,
      };

      // notEnabled recovers via the inline toggle above; only the redirected
      // remedy ("update to successor") still needs a dedicated action row.
      const actionLabel =
        status === 'redirected'
          ? t('ModelSelect.staleModel.redirected.action', { successorName })
          : undefined;

      const actionOption = actionLabel
        ? {
            __stale: true,
            label: (
              <Flexbox horizontal>
                {/* Visual-only button: the sentinel option row owns the click (via
                 * onChange), so pointer events are disabled to keep one hit target. */}
                <Button size={'small'} style={{ pointerEvents: 'none' }}>
                  {actionLabel}
                </Button>
              </Flexbox>
            ),
            value: STALE_ACTION_VALUE,
          }
        : undefined;

      return [
        {
          label: t('ModelSelect.staleModel.current'),
          options: [currentOption, actionOption].filter(Boolean),
        },
        ...(options ?? []),
      ] as SelectProps['options'];
    }, [enabling, handleEnable, options, staleState, t, value]);

    return (
      <TooltipGroup>
        <Select
          allowClear={allowClear}
          className={fallbackStyles.select}
          defaultValue={value ? `${value.provider}/${value.model}` : null}
          disabled={disabled}
          labelRender={labelRender}
          loading={loading || enabling}
          options={finalOptions}
          placeholder={placeholder}
          popupClassName={stylex.props(styles.popup).className}
          popupMatchSelectWidth={popupWidth === undefined ? false : popupWidth}
          size={size}
          value={value ? `${value.provider}/${value.model}` : null}
          variant={variant}
          classNames={{
            itemIndicator: sx(styles.itemIndicator, ITEM_INDICATOR_CLASSNAME).className,
          }}
          optionRender={(option) => {
            const stale = option as unknown as { __stale?: boolean; popupLabel?: ReactNode };
            if (stale.__stale) return stale.popupLabel ?? option.label;

            return (
              <ModelItemRender
                {...(option as ModelOption)}
                {...(option as ModelOption).abilities}
                provider={(option as ModelOption).provider}
                showInfoTag={false}
              />
            );
          }}
          style={{
            minWidth: 200,
            width: initialWidth ? 'initial' : undefined,
            ...style,
          }}
          onChange={(next, option) => {
            if (next == null) {
              onClear?.();
              return;
            }
            if (next === STALE_ACTION_VALUE) {
              if (
                staleState?.status === 'redirected' &&
                staleState.successorId &&
                value?.provider
              ) {
                onChange?.({ model: staleState.successorId, provider: value.provider });
              }
              return;
            }

            const model = next.split('/').slice(1).join('/');
            onChange?.({ model, provider: (option as unknown as ModelOption).provider });
          }}
        />
      </TooltipGroup>
    );
  },
);

export default ModelSelect;
