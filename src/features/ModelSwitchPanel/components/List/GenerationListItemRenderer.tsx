'use client';

import {
  cssVar,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuSubmenuRoot,
  DropdownMenuSubmenuTrigger,
  Flexbox,
  Icon,
  menuSharedStyles,
  Tag,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { LockIcon, LucideArrowRight } from 'lucide-react';
import type { ComponentType } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { PricingMode } from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import ModelDetailPanel from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import { styles as modelSwitchPanelStyles } from '@/features/ModelSwitchPanel/styles';
import type { ListItem } from '@/features/ModelSwitchPanel/types';
import { menuKey, resolveModelDisabledReason } from '@/features/ModelSwitchPanel/utils';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { sx } from '@/styles/sx';
import type { EnabledProviderWithModels } from '@/types/index';

import { DisabledModelReason } from './DisabledModelReason';
import GenerationMultipleProvidersItem from './GenerationMultipleProvidersItem';
import { RESTRICTED_STYLE } from './ModelRowRender';

export interface GenerationListItemRendererProps {
  activeKey: string;
  enabledList: EnabledProviderWithModels[];
  getDisabledReason?: (modelId: string, providerId: string) => string | undefined;
  getRestrictedLabel?: (modelId: string, providerId: string) => string;
  isModelRestricted?: (modelId: string, providerId: string) => boolean;
  item: ListItem;
  ModelItemComponent: ComponentType<any>;
  onBeforeModelSelect?: (modelId: string, providerId: string) => boolean | Promise<boolean>;
  onClose: () => void;
  onModelChange: (modelId: string, providerId: string) => void;
  onRestrictedModelClick?: (modelId: string, providerId: string) => void;
  pricingMode?: PricingMode;
}

const GenerationListItemRenderer = memo<GenerationListItemRendererProps>(
  ({
    item,
    activeKey,
    getDisabledReason,
    getRestrictedLabel,
    isModelRestricted,
    onBeforeModelSelect,
    onClose,
    onModelChange,
    onRestrictedModelClick,
    enabledList,
    ModelItemComponent,
    pricingMode,
  }) => {
    const { t } = useTranslation('components');
    const navigate = useWorkspaceAwareNavigate();
    const [detailOpen, setDetailOpen] = useState(false);

    const selectModel = async (modelId: string, providerId: string) => {
      onClose();
      if ((await onBeforeModelSelect?.(modelId, providerId)) === false) return;

      onModelChange(modelId, providerId);
    };

    switch (item.type) {
      case 'no-provider': {
        return (
          <Flexbox
            horizontal
            className={stylex.props(modelSwitchPanelStyles.menuItem).className}
            gap={8}
            style={{ color: cssVar.colorTextTertiary }}
            onClick={() => {
              onClose();
              navigate('/settings/provider/all');
            }}
          >
            {t('ModelSwitchPanel.emptyProvider')}
            <Icon icon={LucideArrowRight} />
          </Flexbox>
        );
      }

      case 'model-item-single': {
        const singleProvider = item.data.providers[0];
        const key = menuKey(singleProvider.id, item.data.model.id);
        const isActive = key === activeKey;
        const restricted = isModelRestricted?.(item.data.model.id, singleProvider.id);
        const disabledReason = resolveModelDisabledReason(
          { getDisabledReason, isModelRestricted },
          item.data.model.id,
          singleProvider.id,
        );
        const restrictedLabel = restricted
          ? getRestrictedLabel?.(item.data.model.id, singleProvider.id)
          : undefined;

        return (
          <Flexbox style={{ marginBlock: 1, marginInline: 4 }}>
            <DropdownMenuSubmenuRoot open={detailOpen} onOpenChange={setDetailOpen}>
              <DropdownMenuSubmenuTrigger
                aria-description={disabledReason}
                aria-disabled={disabledReason ? true : undefined}
                {...sx(
                  modelSwitchPanelStyles.rowTrigger,
                  isActive && modelSwitchPanelStyles.menuItemActive,
                  !!disabledReason && modelSwitchPanelStyles.rowDisabled,
                  menuSharedStyles.item,
                )}
                onClick={(e) => {
                  e.preventDefault();
                  if (disabledReason) return;
                  setDetailOpen(false);
                  if (restricted) {
                    onRestrictedModelClick?.(item.data.model.id, singleProvider.id);
                    onClose();
                    return;
                  }
                  void selectModel(item.data.model.id, singleProvider.id);
                }}
              >
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={6}
                  justify={'space-between'}
                  style={restricted ? RESTRICTED_STYLE : undefined}
                  width={'100%'}
                >
                  <Flexbox flex={1} style={{ minWidth: 0 }}>
                    <ModelItemComponent
                      {...item.data.model}
                      providerId={singleProvider.id}
                      showPopover={false}
                    />
                  </Flexbox>
                  {disabledReason && <Icon aria-hidden icon={LockIcon} style={{ flex: 'none' }} />}
                  {restrictedLabel && <Tag size="small">{restrictedLabel}</Tag>}
                </Flexbox>
              </DropdownMenuSubmenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={12}>
                  <DropdownMenuPopup
                    className={stylex.props(modelSwitchPanelStyles.detailPopup).className}
                  >
                    {disabledReason && <DisabledModelReason reason={disabledReason} />}
                    <ModelDetailPanel
                      enabledList={enabledList}
                      model={item.data.model.id}
                      pricingMode={pricingMode}
                      provider={singleProvider.id}
                    />
                  </DropdownMenuPopup>
                </DropdownMenuPositioner>
              </DropdownMenuPortal>
            </DropdownMenuSubmenuRoot>
          </Flexbox>
        );
      }

      case 'model-item-multiple': {
        return (
          <GenerationMultipleProvidersItem
            ModelItemComponent={ModelItemComponent}
            activeKey={activeKey}
            enabledList={enabledList}
            getDisabledReason={getDisabledReason}
            getRestrictedLabel={getRestrictedLabel}
            isModelRestricted={isModelRestricted}
            item={item}
            pricingMode={pricingMode}
            onBeforeModelSelect={onBeforeModelSelect}
            onClose={onClose}
            onModelChange={onModelChange}
            onRestrictedModelClick={onRestrictedModelClick}
          />
        );
      }

      default: {
        return null;
      }
    }
  },
);

GenerationListItemRenderer.displayName = 'GenerationListItemRenderer';

export default GenerationListItemRenderer;
