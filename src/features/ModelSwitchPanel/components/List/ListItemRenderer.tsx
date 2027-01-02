import {
  Block,
  cssVar,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuSubmenuRoot,
  DropdownMenuSubmenuTrigger,
  Flexbox,
  Icon,
  menuSharedStyles,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { LucideArrowRight } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { sx } from '@/styles/sx';

import { styles } from '../../styles';
import { type ListItem } from '../../types';
import { menuKey, resolveModelDisabledReason } from '../../utils';
import ModelDetailPanel from '../ModelDetailPanel';
import { DisabledModelReason } from './DisabledModelReason';
import { FAVORITE_ROW_MARKER } from './FavoriteToggle';
import { ModelRowRender, type RowFavorite } from './ModelRowRender';
import { MultipleProvidersModelItem } from './MultipleProvidersModelItem';

interface ListItemRendererProps {
  activeKey: string;
  /** Muted text shown after the active model's name, e.g. its reasoning effort */
  activeSecondaryText?: string;
  /** Why a listed model cannot be picked; a model with a reason renders dimmed and inert. */
  getDisabledReason?: (modelId: string, providerId: string) => string | undefined;
  /** Badge text of a restricted model */
  getRestrictedLabel?: (modelId: string, providerId: string) => string;
  /** Star of a model's row; absent where the panel offers no Favorites tab. */
  getRowFavorite?: (modelId: string, providerId: string) => RowFavorite | undefined;
  isModelRestricted?: (modelId: string, providerId: string) => boolean;
  item: ListItem;
  newLabel: string;
  onBeforeModelSelect?: (modelId: string, providerId: string) => boolean | Promise<boolean>;
  onClose: () => void;
  onModelChange: (modelId: string, providerId: string) => void;
  onRestrictedModelClick?: (modelId: string, providerId: string) => void;
  subscribeScroll?: (cb: () => void) => () => void;
}

export const ListItemRenderer = memo<ListItemRendererProps>(
  ({
    activeKey,
    activeSecondaryText,
    getDisabledReason,
    getRestrictedLabel,
    getRowFavorite,
    isModelRestricted,
    item,
    newLabel,
    onBeforeModelSelect,
    onModelChange,
    onClose,
    onRestrictedModelClick,
    subscribeScroll,
  }) => {
    const { t } = useTranslation('components');
    const navigate = useWorkspaceAwareNavigate();
    const [detailOpen, setDetailOpen] = useState(false);

    const selectModel = async (modelId: string, providerId: string) => {
      onClose();
      if ((await onBeforeModelSelect?.(modelId, providerId)) === false) return;

      onModelChange(modelId, providerId);
    };

    useEffect(() => {
      return subscribeScroll?.(() => setDetailOpen(false));
    }, [subscribeScroll]);

    switch (item.type) {
      case 'no-provider': {
        return (
          <Block
            clickable
            horizontal
            className={stylex.props(styles.menuItem).className}
            gap={8}
            key="no-provider"
            style={{ color: cssVar.colorTextTertiary }}
            variant={'borderless'}
            onClick={() => {
              onClose();
              navigate('/settings/provider/all');
            }}
          >
            {t('ModelSwitchPanel.emptyProvider')}
            <Icon icon={LucideArrowRight} />
          </Block>
        );
      }

      case 'featured-model-item': {
        const key = menuKey(item.provider.id, item.model.id);
        const isActive = key === activeKey;
        const restricted = isModelRestricted?.(item.model.id, item.provider.id);
        const disabledReason = resolveModelDisabledReason(
          { getDisabledReason, isModelRestricted },
          item.model.id,
          item.provider.id,
        );

        return (
          <Flexbox style={{ marginBlock: 1, marginInline: 4 }}>
            <DropdownMenuSubmenuRoot open={detailOpen} onOpenChange={setDetailOpen}>
              <DropdownMenuSubmenuTrigger
                aria-description={disabledReason}
                aria-disabled={disabledReason ? true : undefined}
                {...sx(
                  styles.rowTrigger,
                  isActive && styles.menuItemActive,
                  !!disabledReason && styles.rowDisabled,
                  menuSharedStyles.item,
                  FAVORITE_ROW_MARKER,
                )}
                onClick={(e) => {
                  e.preventDefault();
                  // Inert: the hover panel already says why it cannot be picked.
                  if (disabledReason) return;
                  setDetailOpen(false);
                  if (restricted) {
                    onRestrictedModelClick?.(item.model.id, item.provider.id);
                    onClose();
                    return;
                  }
                  void selectModel(item.model.id, item.provider.id);
                }}
              >
                <ModelRowRender
                  activeEffortLabel={activeSecondaryText}
                  badge={item.type === 'featured-model-item' ? item.badge : undefined}
                  disabled={!!disabledReason}
                  favorite={getRowFavorite?.(item.model.id, item.provider.id)}
                  isActive={isActive}
                  model={item.model}
                  newLabel={newLabel}
                  pricePlaceholder={item.type === 'featured-model-item' ? '—' : undefined}
                  provider={item.provider.id}
                  restricted={restricted}
                  proBadgeLabel={
                    restricted ? getRestrictedLabel?.(item.model.id, item.provider.id) : undefined
                  }
                />
              </DropdownMenuSubmenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={12}>
                  <DropdownMenuPopup className={stylex.props(styles.detailPopup).className}>
                    {disabledReason && <DisabledModelReason reason={disabledReason} />}
                    <ModelDetailPanel model={item.model.id} provider={item.provider.id} />
                  </DropdownMenuPopup>
                </DropdownMenuPositioner>
              </DropdownMenuPortal>
            </DropdownMenuSubmenuRoot>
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

        return (
          <Flexbox style={{ marginBlock: 1, marginInline: 4 }}>
            <DropdownMenuSubmenuRoot open={detailOpen} onOpenChange={setDetailOpen}>
              <DropdownMenuSubmenuTrigger
                aria-description={disabledReason}
                aria-disabled={disabledReason ? true : undefined}
                {...sx(
                  styles.rowTrigger,
                  isActive && styles.menuItemActive,
                  !!disabledReason && styles.rowDisabled,
                  menuSharedStyles.item,
                  FAVORITE_ROW_MARKER,
                )}
                onClick={(e) => {
                  e.preventDefault();
                  // Inert: the hover panel already says why it cannot be picked.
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
                <ModelRowRender
                  activeEffortLabel={activeSecondaryText}
                  disabled={!!disabledReason}
                  favorite={getRowFavorite?.(item.data.model.id, singleProvider.id)}
                  isActive={isActive}
                  model={item.data.model}
                  newLabel={newLabel}
                  provider={singleProvider.id}
                  restricted={restricted}
                  proBadgeLabel={
                    restricted
                      ? getRestrictedLabel?.(item.data.model.id, singleProvider.id)
                      : undefined
                  }
                />
              </DropdownMenuSubmenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={16}>
                  <DropdownMenuPopup className={stylex.props(styles.detailPopup).className}>
                    {disabledReason && <DisabledModelReason reason={disabledReason} />}
                    <ModelDetailPanel model={item.data.model.id} provider={singleProvider.id} />
                  </DropdownMenuPopup>
                </DropdownMenuPositioner>
              </DropdownMenuPortal>
            </DropdownMenuSubmenuRoot>
          </Flexbox>
        );
      }

      case 'model-item-multiple': {
        return (
          <Flexbox key={item.data.displayName} style={{ marginBlock: 1, marginInline: 4 }}>
            <MultipleProvidersModelItem
              activeKey={activeKey}
              activeSecondaryText={activeSecondaryText}
              data={item.data}
              getDisabledReason={getDisabledReason}
              getRestrictedLabel={getRestrictedLabel}
              getRowFavorite={getRowFavorite}
              isModelRestricted={isModelRestricted}
              newLabel={newLabel}
              onBeforeModelSelect={onBeforeModelSelect}
              onClose={onClose}
              onModelChange={onModelChange}
              onRestrictedModelClick={onRestrictedModelClick}
            />
          </Flexbox>
        );
      }

      default: {
        return null;
      }
    }
  },
);

ListItemRenderer.displayName = 'ListItemRenderer';
