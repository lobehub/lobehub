import { Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ShapesIcon, SparklesIcon } from 'lucide-react';
import { type FC, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { ModelIcon } from '@/components/LobeIcons';

import { FEATURED_CATEGORY_ID, OTHER_CATEGORY_ID } from '../const';
import { type ModelCategory } from '../types';

// StyleX resolves `stylex.create` values at build time, so they must be declared in this file.
const RAIL_WIDTH = 48;
const ITEM_SIZE = 36;

const styles = stylex.create({
  indicator: {
    position: 'absolute',
    insetBlock: 8,
    insetInlineEnd: -6,
    width: 3,
    borderRadius: 2,
    backgroundColor: cssVar.colorPrimary,
  },
  item: {
    cursor: 'pointer',

    position: 'relative',

    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: ITEM_SIZE,
    height: ITEM_SIZE,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,

    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },

    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    outlineStyle: { 'default': 'none', ':focus-visible': 'solid' },
    outlineWidth: 2,
    outlineOffset: -2,
    outlineColor: cssVar.colorPrimaryBorder,
  },
  itemActive: {
    color: cssVar.colorText,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillSecondary },
  },
  root: {
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    display: 'flex',
    flexDirection: 'column',
    flexShrink: 0,
    gap: 4,
    alignItems: 'center',

    width: RAIL_WIDTH,
    paddingBlock: 6,
    borderInlineEndWidth: 1,
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorderSecondary,
  },
});

interface CategoryRailProps {
  /** Highlighted category; `undefined` while a search spans every category. */
  activeCategory?: string;
  categories: ModelCategory[];
  onCategoryChange: (category: string) => void;
  /** Id of the list element the selected tab controls. */
  panelId: string;
}

const NAVIGATION_KEYS = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home']);

/** Left rail of the model switch panel: one icon per vendor category, like an app's tab bar. */
export const CategoryRail: FC<CategoryRailProps> = ({
  activeCategory,
  categories,
  onCategoryChange,
  panelId,
}) => {
  const { t } = useTranslation('components');
  // Roving tab stop: Tab enters the rail on the selected category (the first one while a search
  // spans them all), and the arrow keys move between categories, as a vertical tablist does.
  const focusIndex = Math.max(
    0,
    categories.findIndex((item) => item.id === activeCategory),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!NAVIGATION_KEYS.has(event.key) || categories.length === 0) return;
    // The rail sits inside a dropdown menu, whose own arrow-key navigation would move focus away.
    event.preventDefault();
    event.stopPropagation();

    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const from = current === -1 ? focusIndex : current;
    const count = categories.length;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? count - 1
          : event.key === 'ArrowDown'
            ? (from + 1) % count
            : (from - 1 + count) % count;

    tabs[next]?.focus();
    onCategoryChange(categories[next].id);
  };

  return (
    <div
      aria-label={t('ModelSwitchPanel.category.label')}
      aria-orientation="vertical"
      role="tablist"
      {...stylex.props(styles.root)}
      onKeyDown={handleKeyDown}
    >
      {categories.map((category, index) => {
        const active = category.id === activeCategory;
        const label =
          category.id === FEATURED_CATEGORY_ID
            ? t('ModelSwitchPanel.category.featured')
            : category.id === OTHER_CATEGORY_ID
              ? t('ModelSwitchPanel.category.other')
              : category.name;

        return (
          <Tooltip key={category.id} placement="right" title={label}>
            <button
              aria-controls={panelId}
              aria-label={label}
              aria-selected={active}
              role="tab"
              tabIndex={index === focusIndex ? 0 : -1}
              type="button"
              {...stylex.props(styles.item, active && styles.itemActive)}
              onClick={() => onCategoryChange(category.id)}
            >
              {category.id === FEATURED_CATEGORY_ID ? (
                <Icon icon={SparklesIcon} size={18} />
              ) : category.iconModelId ? (
                <ModelIcon model={category.iconModelId} size={20} />
              ) : (
                <Icon icon={ShapesIcon} size={18} />
              )}
              {active && <span {...stylex.props(styles.indicator)} />}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
};
