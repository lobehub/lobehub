'use client';

import {
  cssVar,
  cx,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuSubmenuRoot,
  DropdownMenuSubmenuTrigger,
  Flexbox,
  menuSharedStyles,
} from '@lobehub/ui';
import { Check } from 'lucide-react';
import type { ComponentType } from 'react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderItemRender } from '@/components/ModelSelect';
import { ICON_SIZE } from '@/const/iconSize';
import type { PricingMode } from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import ModelDetailPanel from '@/features/ModelSwitchPanel/components/ModelDetailPanel';
import { styles as modelSwitchPanelStyles } from '@/features/ModelSwitchPanel/styles';
import type { ListItem } from '@/features/ModelSwitchPanel/types';
import { menuKey } from '@/features/ModelSwitchPanel/utils';
import type { EnabledProviderWithModels } from '@/types/index';

interface GenerationMultipleProvidersItemProps {
  activeKey: string;
  enabledList: EnabledProviderWithModels[];
  item: Extract<ListItem, { type: 'model-item-multiple' }>;
  ModelItemComponent: ComponentType<any>;
  onClose: () => void;
  onModelChange: (modelId: string, providerId: string) => void;
  pricingMode?: PricingMode;
}

const GenerationMultipleProvidersItem = memo<GenerationMultipleProvidersItemProps>(
  ({ item, activeKey, onClose, onModelChange, enabledList, ModelItemComponent, pricingMode }) => {
    const { t } = useTranslation('components');
    const [subOpen, setSubOpen] = useState(false);
    const activeProvider = item.data.providers.find(
      (p) => menuKey(p.id, item.data.model.id) === activeKey,
    );
    const isActive = !!activeProvider;

    return (
      <Flexbox style={{ marginBlock: 1, marginInline: 4 }}>
        <DropdownMenuSubmenuRoot open={subOpen} onOpenChange={setSubOpen}>
          <DropdownMenuSubmenuTrigger
            className={cx(
              menuSharedStyles.item,
              modelSwitchPanelStyles.rowTrigger,
              isActive && modelSwitchPanelStyles.menuItemActive,
            )}
            onClick={() => {
              setSubOpen(false);
              onModelChange(item.data.model.id, (activeProvider ?? item.data.providers[0]).id);
              onClose();
            }}
          >
            <ModelItemComponent
              {...item.data.model}
              providerId={(activeProvider ?? item.data.providers[0]).id}
              showPopover={false}
            />
          </DropdownMenuSubmenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={12}>
              <DropdownMenuPopup
                className={cx(
                  modelSwitchPanelStyles.detailPopup,
                  modelSwitchPanelStyles.dropdownMenu,
                )}
              >
                <ModelDetailPanel
                  enabledList={enabledList}
                  model={item.data.model.id}
                  pricingMode={pricingMode}
                  provider={(activeProvider ?? item.data.providers[0]).id}
                />
                <Flexbox gap={4} paddingBlock={8} paddingInline={8}>
                  <Flexbox style={{ color: cssVar.colorTextSecondary, fontSize: 12 }}>
                    {t('ModelSwitchPanel.useModelFrom')}
                  </Flexbox>
                  {item.data.providers.map((p) => {
                    const pKey = menuKey(p.id, item.data.model.id);
                    const isProviderActive = isActive ? activeKey === pKey : p.id === 'lobehub';
                    return (
                      <Flexbox
                        horizontal
                        className={modelSwitchPanelStyles.menuItem}
                        key={pKey}
                        onClick={() => {
                          onModelChange(item.data.model.id, p.id);
                          onClose();
                        }}
                      >
                        <ProviderItemRender
                          logo={p.logo}
                          name={p.name}
                          provider={p.id}
                          source={p.source}
                        />
                        {isProviderActive ? <Check size={ICON_SIZE.md} /> : null}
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
