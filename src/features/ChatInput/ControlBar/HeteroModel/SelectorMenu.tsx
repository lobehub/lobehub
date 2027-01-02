import type {
  HeterogeneousProviderConfig,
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
import { memo, useState } from 'react';

import { buildSelectorSubmenu } from '../../components/buildSelectorSubmenu';
import Trigger from '../../components/SelectorTrigger';
import { ModelCatalogSelector } from './ModelCatalogSelector';
import { useHeteroSelector } from './useHeteroSelector';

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
    const [open, setOpen] = useState(false);
    const { select, view } = useHeteroSelector({
      agentId,
      capability,
      modelLocked,
      open,
      patch,
      provider,
      topicPin,
      topicScoped,
    });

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
