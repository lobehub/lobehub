import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon, Tag, Tooltip } from '@lobehub/ui';
import { LockIcon } from 'lucide-react';
import { type AiModelForSelect } from 'model-bank';
import { memo } from 'react';

import { ProviderIcon } from '@/components/LobeIcons';
import { ModelItemRender } from '@/components/ModelSelect';

import { useModelEffortLabel } from '../../hooks/useModelEffortLabel';
import { type ProviderSummary } from '../../types';
import { FavoriteToggle } from './FavoriteToggle';
import { ImageOutputMark, ModelRowMeta } from './ModelRowMeta';

/** The star of a row, absent where the panel offers no Favorites tab. */
export interface RowFavorite {
  favorite: boolean;
  /**
   * Whether the row is in the Favorites tab, where every row is starred, so a set star shows only
   * on hover.
   */
  inFavoritesTab?: boolean;
  onToggle: () => void;
  /**
   * The row's provider, set in a Favorites tab that mixes providers, so the same model starred from
   * two providers does not show as two identical rows. Unset when every star comes from one
   * provider (a LobeHub-only account), where the icon would repeat on every row.
   */
  provider?: ProviderSummary;
}

interface ModelRowRenderProps {
  /**
   * Effort label from the host for the active row. It wins over the saved
   * per-model default because a topic can pin its own effort for that model.
   */
  activeEffortLabel?: string;
  /** Tag after the name, e.g. what sets a featured model apart. */
  badge?: string;
  /** The viewer cannot pick this model: a lock marks the row the panel dims. */
  disabled?: boolean;
  favorite?: RowFavorite;
  isActive?: boolean;
  model: AiModelForSelect;
  newLabel: string;
  /** Text for the price column when the model has no price to compare, e.g. a featured model. */
  pricePlaceholder?: string;
  proBadgeLabel?: string;
  provider: string;
  /**
   * The viewer's plan does not include this model. The row stays clickable for the upgrade
   * prompt, so only its content is dimmed and the hover background keeps full strength.
   */
  restricted?: boolean;
}

/** Dims a model the viewer's plan does not include, as `rowDisabled` dims an inert one. */
export const RESTRICTED_STYLE = { opacity: 0.5 };

/** One model row of the switch panel: name, reasoning effort and comparison meta. */
export const ModelRowRender = memo<ModelRowRenderProps>(
  ({
    activeEffortLabel,
    badge,
    disabled,
    favorite,
    isActive,
    model,
    newLabel,
    pricePlaceholder,
    proBadgeLabel,
    provider,
    restricted,
  }) => {
    const effortLabel = useModelEffortLabel(model.id, provider);

    return (
      <ModelItemRender
        {...model}
        {...model.abilities}
        // The star column already keeps the name off the data columns, so the gap between them
        // shrinks to what the default spacing would leave without a star.
        gap={favorite ? 8 : undefined}
        newBadgeLabel={newLabel}
        proBadgeLabel={proBadgeLabel}
        provider={provider}
        secondaryText={(isActive && activeEffortLabel) || effortLabel}
        style={restricted ? RESTRICTED_STYLE : undefined}
        extra={
          <Flexbox horizontal align={'center'} gap={4} style={{ flex: 'none' }}>
            {/*
             * The star sits left of the data columns, not at the row's end: an unstarred star is
             * hidden, and at the end it would leave blank space after the price on most rows. Here
             * it fills the space the name side gives up, and stars still line up in one column.
             */}
            {favorite && (
              <FavoriteToggle
                favorite={favorite.favorite}
                hideStarred={!!favorite.inFavoritesTab}
                onToggle={favorite.onToggle}
              />
            )}
            <ModelRowMeta model={model} pricePlaceholder={pricePlaceholder} provider={provider} />
          </Flexbox>
        }
        nameSuffix={
          <>
            {favorite?.provider && (
              <Tooltip title={favorite.provider.name}>
                <ProviderIcon
                  provider={favorite.provider.id}
                  size={ICON_SIZE.sm}
                  style={{ flex: 'none' }}
                  type={'mono'}
                />
              </Tooltip>
            )}
            {model.abilities?.imageOutput && <ImageOutputMark />}
            {disabled && <Icon aria-hidden icon={LockIcon} style={{ flex: 'none' }} />}
            {badge && (
              <Tag color="green" size="small" style={{ flex: 'none' }}>
                {badge}
              </Tag>
            )}
          </>
        }
      />
    );
  },
);

ModelRowRender.displayName = 'ModelRowRender';
