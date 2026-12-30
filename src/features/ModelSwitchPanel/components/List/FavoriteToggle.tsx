import { ActionIcon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { StarIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

// StyleX resolves `stylex.create` values at build time, so they must be declared in this file.
const styles = stylex.create({
  // Hidden until its row is hovered or focused (a keyboard-highlighted menu item holds focus), so
  // unstarred rows stay quiet. A touch screen has no hover to reveal it, so it stays visible there.
  onHover: {
    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      ':focus-visible': 1,
      [stylex.when.ancestor(':hover')]: 1,
      [stylex.when.ancestor(':focus-visible')]: 1,
    },
  },
  starred: {
    color: cssVar.colorWarning,
  },
});

/** Class of a model row, which the star watches for hover and focus. */
export const FAVORITE_ROW_MARKER = stylex.props(stylex.defaultMarker()).className;

interface FavoriteToggleProps {
  favorite: boolean;
  /**
   * Show a set star only on hover too. In the Favorites tab every row is starred, so a lit star on
   * each would say nothing.
   */
  hideStarred?: boolean;
  onToggle: () => void;
}

/** Star at the end of a model row that adds the model to the Favorites tab or takes it out. */
export const FavoriteToggle = memo<FavoriteToggleProps>(({ favorite, hideStarred, onToggle }) => {
  const { t } = useTranslation('components');
  const label = favorite ? t('ModelSwitchPanel.removeFavorite') : t('ModelSwitchPanel.addFavorite');

  return (
    <ActionIcon
      {...stylex.props((!favorite || hideStarred) && styles.onHover, favorite && styles.starred)}
      aria-label={label}
      aria-pressed={favorite}
      fill={favorite ? 'currentColor' : 'none'}
      icon={StarIcon}
      size={'small'}
      onPointerDown={(event) => event.stopPropagation()}
      title={label}
      // The star sits inside the row's menu item: keep its press from picking the model.
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
    />
  );
});

FavoriteToggle.displayName = 'FavoriteToggle';
