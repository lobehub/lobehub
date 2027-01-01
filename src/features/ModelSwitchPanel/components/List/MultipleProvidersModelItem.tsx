import {
  DropdownMenuGroup,
  DropdownMenuGroupLabel,
  DropdownMenuItem,
  DropdownMenuItemIcon,
  DropdownMenuItemLabel,
  DropdownMenuPopup,
  DropdownMenuPortal,
  DropdownMenuPositioner,
  DropdownMenuSubmenuRoot,
  DropdownMenuSubmenuTrigger,
  Flexbox,
  menuSharedStyles,
  Tag,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Check } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ProviderItemRender } from '@/components/ModelSelect';
import { useDensityTokens } from '@/styles/density';
import { sx } from '@/styles/sx';

import { styles } from '../../styles';
import { type ModelWithProviders } from '../../types';
import { menuKey, resolveModelDisabledReason } from '../../utils';
import ModelDetailPanel from '../ModelDetailPanel';
import { DisabledModelReason } from './DisabledModelReason';
import { FAVORITE_ROW_MARKER } from './FavoriteToggle';
import { ModelRowRender, RESTRICTED_STYLE, type RowFavorite } from './ModelRowRender';

interface MultipleProvidersModelItemProps {
  activeKey: string;
  /** Muted text shown after the name when this model is the active one */
  activeSecondaryText?: string;
  data: ModelWithProviders;
  defaultProviderId?: string;
  /** Why a listed model cannot be picked from a provider; that choice renders dimmed and inert. */
  getDisabledReason?: (modelId: string, providerId: string) => string | undefined;
  /** Badge text of a restricted model */
  getRestrictedLabel?: (modelId: string, providerId: string) => string;
  /** Star of a model's row; absent where the panel offers no Favorites tab. */
  getRowFavorite?: (modelId: string, providerId: string) => RowFavorite | undefined;
  isModelRestricted?: (modelId: string, providerId: string) => boolean;
  newLabel: string;
  onBeforeModelSelect?: (modelId: string, providerId: string) => boolean | Promise<boolean>;
  onClose: () => void;
  onModelChange: (modelId: string, providerId: string) => void;
  onRestrictedModelClick?: (modelId: string, providerId: string) => void;
}

export const MultipleProvidersModelItem = memo<MultipleProvidersModelItemProps>(
  ({
    activeKey,
    activeSecondaryText,
    data,
    getDisabledReason,
    getRestrictedLabel,
    getRowFavorite,
    isModelRestricted,
    newLabel,
    onBeforeModelSelect,
    onModelChange,
    onClose,
    onRestrictedModelClick,
  }) => {
    const { t } = useTranslation('components');
    const { iconSize } = useDensityTokens();
    const [submenuOpen, setSubmenuOpen] = useState(false);

    const activeProvider = data.providers.find((p) => menuKey(p.id, data.model.id) === activeKey);
    const isActive = !!activeProvider;
    const defaultProvider = data.providers[0];
    const defaultProviderRestricted = Boolean(
      defaultProvider && isModelRestricted?.(data.model.id, defaultProvider.id),
    );

    const disabledReasonOf = (providerId: string) =>
      resolveModelDisabledReason(
        { getDisabledReason, isModelRestricted },
        data.model.id,
        providerId,
      );
    const defaultDisabledReason = defaultProvider
      ? disabledReasonOf(defaultProvider.id)
      : undefined;
    const popupProvider = activeProvider ?? data.providers[0];
    const popupDisabledReason = popupProvider ? disabledReasonOf(popupProvider.id) : undefined;
    const allDisabled =
      !!getDisabledReason &&
      data.providers.length > 0 &&
      data.providers.every((p) => !!disabledReasonOf(p.id));

    const allRestricted =
      isModelRestricted &&
      data.providers.length > 0 &&
      data.providers.every((p) => isModelRestricted(data.model.id, p.id));

    const selectModel = async (providerId: string) => {
      setSubmenuOpen(false);
      onClose();
      if ((await onBeforeModelSelect?.(data.model.id, providerId)) === false) return;

      onModelChange(data.model.id, providerId);
    };

    return (
      <DropdownMenuSubmenuRoot
        open={submenuOpen}
        onOpenChange={(open) => {
          if (allRestricted && open) return;
          setSubmenuOpen(open);
        }}
      >
        <DropdownMenuSubmenuTrigger
          aria-description={defaultDisabledReason}
          aria-disabled={allDisabled ? true : undefined}
          {...sx(
            styles.rowTrigger,
            isActive && styles.menuItemActive,
            allDisabled && styles.rowDisabled,
            menuSharedStyles.item,
            FAVORITE_ROW_MARKER,
          )}
          onClick={() => {
            // Inert: the hover panel says why; another provider can still be picked there.
            if (defaultDisabledReason) return;
            if (defaultProviderRestricted && defaultProvider) {
              onRestrictedModelClick?.(data.model.id, defaultProvider.id);
              onClose();
              return;
            }
            if (!defaultProvider) {
              onClose();
              return;
            }
            void selectModel(defaultProvider.id);
          }}
        >
          <ModelRowRender
            activeEffortLabel={activeSecondaryText}
            disabled={allDisabled}
            // A search row merges providers; its star acts on the provider a click on the row picks.
            favorite={defaultProvider && getRowFavorite?.(data.model.id, defaultProvider.id)}
            isActive={isActive}
            model={data.model}
            newLabel={newLabel}
            provider={(activeProvider ?? defaultProvider)?.id ?? ''}
            restricted={allRestricted}
            proBadgeLabel={
              defaultProviderRestricted && defaultProvider
                ? getRestrictedLabel?.(data.model.id, defaultProvider.id)
                : undefined
            }
          />
        </DropdownMenuSubmenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuPositioner anchor={null} placement="rightTop" sideOffset={12}>
            <DropdownMenuPopup
              className={stylex.props(styles.detailPopup, styles.dropdownMenu).className}
            >
              {/* The reason of the provider whose details this popup shows. */}
              {popupDisabledReason && <DisabledModelReason reason={popupDisabledReason} />}
              <ModelDetailPanel model={data.model.id} provider={popupProvider.id} />
              <DropdownMenuGroup>
                <DropdownMenuGroupLabel>
                  {t('ModelSwitchPanel.useModelFrom')}
                </DropdownMenuGroupLabel>
                {data.providers.map((p) => {
                  const key = menuKey(p.id, data.model.id);
                  const isProviderActive = isActive ? activeKey === key : p.id === 'lobehub';
                  const providerRestricted = isModelRestricted?.(data.model.id, p.id);
                  const providerDisabledReason = disabledReasonOf(p.id);
                  const providerDisabled = !!providerDisabledReason;

                  return (
                    <DropdownMenuItem
                      aria-description={providerDisabledReason}
                      className={stylex.props(styles.dropdownMenuItem).className}
                      disabled={providerDisabled}
                      key={key}
                      title={providerDisabledReason}
                      onClick={() => {
                        if (providerDisabled) return;
                        if (providerRestricted) {
                          onRestrictedModelClick?.(data.model.id, p.id);
                          onClose();
                          return;
                        }
                        void selectModel(p.id);
                      }}
                    >
                      <DropdownMenuItemIcon>
                        {isProviderActive ? <Check size="1em" /> : null}
                      </DropdownMenuItemIcon>
                      <DropdownMenuItemLabel>
                        {/* Dimmed like a restricted model row, still clickable for the upsell. */}
                        <Flexbox
                          horizontal
                          align="center"
                          gap={8}
                          style={providerRestricted ? RESTRICTED_STYLE : undefined}
                        >
                          <Flexbox horizontal align="center" style={{ flex: 'none' }}>
                            <ProviderItemRender
                              logo={p.logo}
                              name={p.name}
                              provider={p.id}
                              size={iconSize}
                              source={p.source}
                              type={'avatar'}
                            />
                          </Flexbox>
                          {providerRestricted && getRestrictedLabel && (
                            <Tag size="small">{getRestrictedLabel(data.model.id, p.id)}</Tag>
                          )}
                        </Flexbox>
                      </DropdownMenuItemLabel>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuGroup>
            </DropdownMenuPopup>
          </DropdownMenuPositioner>
        </DropdownMenuPortal>
      </DropdownMenuSubmenuRoot>
    );
  },
);

MultipleProvidersModelItem.displayName = 'MultipleProvidersModelItem';
