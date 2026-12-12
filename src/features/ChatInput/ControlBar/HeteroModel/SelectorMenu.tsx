import type {
  HeterogeneousAgentMode,
  HeterogeneousProviderConfig,
  HeterogeneousReasoningEffort,
  HeterogeneousSpeedMode,
  HeterogeneousTopicPin,
  HeteroSelection,
  HeteroSelectorCapability,
  ListHeterogeneousAgentModelsParams,
} from '@lobechat/types';
import {
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  renderDropdownMenuItems,
  Tooltip,
} from '@lobehub/ui';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { buildSelectorSubmenu } from '../../components/buildSelectorSubmenu';
import Trigger from '../../components/SelectorTrigger';
import { ModelCatalogSelector } from './ModelCatalogSelector';
import { buildSelectorView, resolveModelSwitchSelection } from './selectorView';
import { useTargetModelCatalog } from './useTargetModelCatalog';

interface SelectorMenuProps {
  agentId?: string;
  capability: HeteroSelectorCapability;
  /** Shows the current values without opening; `permissionReason` says why on hover. */
  disabled?: boolean;
  /** Why the model cannot change here; see `buildSelectorView`. */
  modelLocked?: string;
  patch: (selection: HeteroSelection) => Promise<void>;
  permissionReason?: string;
  provider: HeterogeneousProviderConfig;
  topicPin?: HeterogeneousTopicPin;
  topicScoped?: boolean;
}

const SelectorMenu = memo<SelectorMenuProps>(
  ({
    agentId,
    capability,
    disabled,
    modelLocked,
    patch,
    permissionReason,
    provider,
    topicPin,
    topicScoped,
  }) => {
    const { t } = useTranslation('chat');
    const [open, setOpen] = useState(false);
    const { data } = useTargetModelCatalog({
      agentId,
      enabled: !!capability.speed || provider.type === 'antigravity',
      open,
      type: provider.type as ListHeterogeneousAgentModelsParams['type'],
    });
    const models = data?.models;

    const view = useMemo(
      () =>
        buildSelectorView({ capability, modelLocked, models, provider, t, topicPin, topicScoped }),
      [capability, modelLocked, models, provider, t, topicPin, topicScoped],
    );

    const select = useCallback(
      (key: string, value: string) => {
        if (key === 'model' && modelLocked) return;
        if (key === 'model' && capability.model) {
          const selection = resolveModelSwitchSelection({
            capability: { ...capability, model: capability.model },
            effort: view.legacyEffort ?? capability.effort?.resolve(provider),
            models: models ?? [],
            speed: view.speed,
            value,
          });
          return void patch(
            view.legacyEffort ? { effort: view.legacyEffort, ...selection } : selection,
          );
        }

        if (key === 'mode') return void patch({ mode: value as HeterogeneousAgentMode });
        if (key === 'speed') return void patch({ speed: value as HeterogeneousSpeedMode });

        void patch({
          effort: value as HeterogeneousReasoningEffort,
          ...(view.legacyEffort ? { model: view.model } : {}),
        });
      },
      [capability, modelLocked, models, patch, provider, view.legacyEffort, view.model, view.speed],
    );

    const items = view.dimensions.map((dimension) =>
      buildSelectorSubmenu({
        current: dimension.current,
        label: dimension.label,
        onSelect: (value: string) => select(dimension.key, value),
        options: dimension.options,
        valueLabel: dimension.valueLabel,
      }),
    );

    if (disabled)
      return (
        <Tooltip title={permissionReason}>
          <Trigger
            aria-disabled
            ariaLabel={view.ariaLabel}
            fast={view.isFastSpeed}
            secondaryText={view.triggerLabel.secondaryText}
            style={{ cursor: 'default' }}
            text={view.triggerLabel.text}
          />
        </Tooltip>
      );

    return (
      <DropdownMenuRoot open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger nativeButton={false}>
          <Trigger
            ariaLabel={view.ariaLabel}
            fast={view.isFastSpeed}
            secondaryText={view.triggerLabel.secondaryText}
            text={view.triggerLabel.text}
          />
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          {/* The trigger label changes width as selections change, and it sits in the
              right-anchored send area — only its right edge holds still. Aligning to
              the left edge drags the open popup sideways on every pick. */}
          <DropdownMenuPositioner placement="topRight" sideOffset={8}>
            <DropdownMenuPopup style={{ width: 240 }}>
              {view.isCatalogModel && (
                <ModelCatalogSelector
                  agentId={agentId}
                  disabled={false}
                  model={view.model}
                  permissionReason={permissionReason}
                  type={provider.type as ListHeterogeneousAgentModelsParams['type']}
                  variant="submenu"
                  onSelect={(value) => select('model', value)}
                />
              )}
              {renderDropdownMenuItems(items)}
            </DropdownMenuPopup>
          </DropdownMenuPositioner>
        </DropdownMenuPortal>
      </DropdownMenuRoot>
    );
  },
);

SelectorMenu.displayName = 'HeteroModelSelectorMenu';

export default SelectorMenu;
