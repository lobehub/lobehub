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
import { Check, LockIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderItemRender } from '@/components/ModelSelect';
import { ICON_SIZE } from '@/const/iconSize';
import type { PricingMode } from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import ModelDetailPanel from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import { styles as modelSwitchPanelStyles } from '@/features/ModelSwitchPanel/styles';
import type { ListItem } from '@/features/ModelSwitchPanel/types';
import { menuKey, resolveModelDisabledReason } from '@/features/ModelSwitchPanel/utils';
import { sx } from '@/styles/sx';
import type { EnabledProviderWithModels } from '@/types/index';

import { DisabledModelReason } from './DisabledModelReason';
import { RESTRICTED_STYLE } from './ModelRowRender';

interface GenerationMultipleProvidersItemProps {
  activeKey: string;
  enabledList: EnabledProviderWithModels[];
  getDisabledReason?: (modelId: string, providerId: string) => string | undefined;
  getRestrictedLabel?: (modelId: string, providerId: string) => string;
  isModelRestricted?: (modelId: string, providerId: string) => boolean;
  item: Extract<ListItem, { type: 'model-item-multiple' }>;
  ModelItemComponent: ComponentType<any>;
  onBeforeModelSelect?: (modelId: string, providerId: string) => boolean | Promise<boolean>;
  onClose: () => void;
  onModelChange: (modelId: string, providerId: string) => void;
  onRestrictedModelClick?: (modelId: string, providerId: string) => void;
  pricingMode?: PricingMode;
}

const GenerationMultipleProvidersItem = memo<GenerationMultipleProvidersItemProps>(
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
    const [subOpen, setSubOpen] = useState(false);
    const activeProvider = item.data.providers.find(
      (p) => menuKey(p.id, item.data.model.id) === activeKey,
    );
    const isActive = !!activeProvider;
    const primaryProvider = activeProvider ?? item.data.providers[0];
    const providerStates = item.data.providers.map((p) => {
      const restricted = !!isModelRestricted?.(item.data.model.id, p.id);
      const disabledReason = resolveModelDisabledReason(
        { getDisabledReason, isModelRestricted },
        item.data.model.id,
        p.id,
      );
      return { disabledReason, provider: p, restricted };
    });
    const allDisabled = providerStates.every((state) => !!state.disabledReason);
    const allRestricted = providerStates.every((state) => state.restricted);
    const primaryState =
      providerStates.find((state) => state.provider.id === primaryProvider.id) ?? providerStates[0];
    const primaryRestricted = primaryState.restricted;
    const primaryDisabledReason = primaryState.disabledReason;
    const triggerRestrictedLabel = allRestricted
      ? getRestrictedLabel?.(item.data.model.id, primaryProvider.id)
      : undefined;

    const selectModel = async (modelId: string, providerId: string) => {
      onClose();
      if ((await onBeforeModelSelect?.(modelId, providerId)) === false) return;

      onModelChange(modelId, providerId);
    };

    return (
      <Flexbox style={{ marginBlock: 1, marginInline: 4 }}>
        <DropdownMenuSubmenuRoot open={subOpen} onOpenChange={setSubOpen}>
          <DropdownMenuSubmenuTrigger
            aria-description={allDisabled ? primaryDisabledReason : undefined}
            aria-disabled={allDisabled ? true : undefined}
            {...sx(
              modelSwitchPanelStyles.rowTrigger,
              isActive && modelSwitchPanelStyles.menuItemActive,
              allDisabled && modelSwitchPanelStyles.rowDisabled,
              menuSharedStyles.item,
            )}
            onClick={(e) => {
              e.preventDefault();
              if (primaryDisabledReason) return;
              setSubOpen(false);
              if (primaryRestricted) {
                onRestrictedModelClick?.(item.data.model.id, primaryProvider.id);
                onClose();
                return;
              }
              void selectModel(item.data.model.id, primaryProvider.id);
            }}
          >
            <Flexbox
              horizontal
              align={'center'}
              gap={6}
              justify={'space-between'}
              style={allRestricted ? RESTRICTED_STYLE : undefined}
              width={'100%'}
            >
              <Flexbox flex={1} style={{ minWidth: 0 }}>
                <ModelItemComponent
                  {...item.data.model}
                  providerId={primaryProvider.id}
                  showPopover={false}
                />
              </Flexbox>
              {allDisabled && <Icon aria-hidden icon={LockIcon} style={{ flex: 'none' }} />}
              {triggerRestrictedLabel && <Tag size="small">{triggerRestrictedLabel}</Tag>}
            </Flexbox>
          </DropdownMenuSubmenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={12}>
              <DropdownMenuPopup
                className={
                  stylex.props(
                    modelSwitchPanelStyles.detailPopup,
                    modelSwitchPanelStyles.dropdownMenu,
                  ).className
                }
              >
                {primaryDisabledReason && <DisabledModelReason reason={primaryDisabledReason} />}
                <ModelDetailPanel
                  enabledList={enabledList}
                  model={item.data.model.id}
                  pricingMode={pricingMode}
                  provider={primaryProvider.id}
                />
                <Flexbox gap={4} paddingBlock={8} paddingInline={8}>
                  <Flexbox style={{ color: cssVar.colorTextSecondary, fontSize: 12 }}>
                    {t('ModelSwitchPanel.useModelFrom')}
                  </Flexbox>
                  {item.data.providers.map((p) => {
                    const pKey = menuKey(p.id, item.data.model.id);
                    const isProviderActive = isActive ? activeKey === pKey : p.id === 'lobehub';
                    const providerRestricted = isModelRestricted?.(item.data.model.id, p.id);
                    const providerDisabledReason = resolveModelDisabledReason(
                      { getDisabledReason, isModelRestricted },
                      item.data.model.id,
                      p.id,
                    );
                    const providerRestrictedLabel = providerRestricted
                      ? getRestrictedLabel?.(item.data.model.id, p.id)
                      : undefined;
                    return (
                      <Flexbox
                        horizontal
                        align={'center'}
                        aria-description={providerDisabledReason}
                        aria-disabled={providerDisabledReason ? true : undefined}
                        justify={'space-between'}
                        key={pKey}
                        style={providerRestricted ? RESTRICTED_STYLE : undefined}
                        title={providerDisabledReason}
                        className={
                          stylex.props(
                            modelSwitchPanelStyles.menuItem,
                            !!providerDisabledReason && modelSwitchPanelStyles.rowDisabled,
                          ).className
                        }
                        onClick={() => {
                          if (providerDisabledReason) return;
                          if (providerRestricted) {
                            onRestrictedModelClick?.(item.data.model.id, p.id);
                            onClose();
                            return;
                          }
                          void selectModel(item.data.model.id, p.id);
                        }}
                      >
                        <ProviderItemRender
                          logo={p.logo}
                          name={p.name}
                          provider={p.id}
                          source={p.source}
                        />
                        {providerDisabledReason ? (
                          <Icon aria-hidden icon={LockIcon} style={{ flex: 'none' }} />
                        ) : providerRestrictedLabel ? (
                          <Tag size="small">{providerRestrictedLabel}</Tag>
                        ) : isProviderActive ? (
                          <Check size={ICON_SIZE.md} />
                        ) : null}
                      </Flexbox>
                    );
                  })}
                </Flexbox>
              </DropdownMenuPopup>
            </DropdownMenuPositioner>
          </DropdownMenuPortal>
        </DropdownMenuSubmenuRoot>
      </Flexbox>
    );
  },
);

GenerationMultipleProvidersItem.displayName = 'GenerationMultipleProvidersItem';

export default GenerationMultipleProvidersItem;
