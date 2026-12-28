import { type DropdownItem, DropdownMenu, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowDownUpIcon, BotIcon, ChevronDownIcon, ClockIcon, GlobeIcon } from 'lucide-react';
import { memo, type MouseEvent, type RefObject, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useCommandMenuContext } from '../CommandMenuContext';
import type { ValidSearchType } from '../utils/queryParser';
import {
  getPrimaryFilterTypes,
  type SearchSortMode,
  SECONDARY_FILTER_TYPES_GLOBAL,
  TIME_RANGE_PRESETS,
  type TimeRangePreset,
} from '../utils/searchFilters';

const MENU_POSITIONER_PROPS = { style: { zIndex: 10_000 } } as const;

const TIME_RANGE_LABEL_KEY: Record<TimeRangePreset, string> = {
  '30d': 'cmdk.filter.time30d',
  '7d': 'cmdk.filter.time7d',
  '90d': 'cmdk.filter.time90d',
  'all': 'cmdk.filter.timeAll',
  'today': 'cmdk.filter.timeToday',
};

const styles = stylex.create({
  bar: {
    display: 'flex',
    flexShrink: 0,
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: 6,
    paddingInline: 12,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  chip: {
    cursor: 'pointer',
    userSelect: 'none',
    display: 'inline-flex',
    flexShrink: 0,
    gap: 4,
    alignItems: 'center',
    height: 24,
    paddingBlock: 0,
    paddingInline: 8,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: 6,
    backgroundColor: {
      ':hover': cssVar.colorFillTertiary,
      'default': 'transparent',
    },
    color: {
      ':hover': cssVar.colorText,
      'default': cssVar.colorTextSecondary,
    },
    font: 'inherit',
    fontSize: 12,
    fontWeight: 400,
    lineHeight: '24px',
    whiteSpace: 'nowrap',
    transition: 'background-color 120ms ease, color 120ms ease',
  },
  chipActive: {
    backgroundColor: {
      ':hover': cssVar.colorFillSecondary,
      'default': cssVar.colorFillSecondary,
    },
    color: {
      ':hover': cssVar.colorText,
      'default': cssVar.colorText,
    },
    fontWeight: 500,
  },
  chips: {
    'overflowX': 'auto',
    'display': 'flex',
    'flex': '1',
    'gap': 2,
    'alignItems': 'center',
    'minWidth': 0,
    'scrollbarWidth': 'none',
    '::-webkit-scrollbar': {
      display: 'none',
    },
  },
  controls: {
    display: 'flex',
    flexShrink: 0,
    gap: 2,
    alignItems: 'center',
  },
});

interface FilterBarProps {
  onFilterChange: () => void;
  onRestoreFocus: () => void;
  portalContainer?: RefObject<HTMLElement | null>;
}

const keepInputFocus = (event: MouseEvent) => {
  event.preventDefault();
};

const FilterBar = memo<FilterBarProps>(({ onFilterChange, onRestoreFocus, portalContainer }) => {
  // Portal FilterBar dropdowns into the dialog wrapper so they share CommandMenu's
  // z-index stacking context above the overlay without triggering overlay click-to-close.
  const portalProps = useMemo(
    () => (portalContainer ? { container: portalContainer } : undefined),
    [portalContainer],
  );
  const { t } = useTranslation('common');
  const {
    activeAgentId,
    clearAgentScope,
    detectedAgentId,
    restoreAgentScope,
    setSortMode,
    setTimeRangePreset,
    setTypeFilter,
    sortMode,
    timeRangePreset,
    typeFilter,
  } = useCommandMenuContext();

  const isAgentScoped = Boolean(activeAgentId);
  const primaryTypes = getPrimaryFilterTypes(isAgentScoped);
  const secondaryTypes = useMemo(
    () => (isAgentScoped ? [] : SECONDARY_FILTER_TYPES_GLOBAL),
    [isAgentScoped],
  );
  const activeSecondaryType =
    typeFilter && secondaryTypes.includes(typeFilter) ? typeFilter : undefined;

  const getTypeLabel = (type: ValidSearchType | undefined) =>
    type ? t(`cmdk.search.${type}`) : t('cmdk.filter.all');

  const getTimeLabel = (preset: TimeRangePreset) => t(TIME_RANGE_LABEL_KEY[preset] as any);

  const getSortLabel = (mode: SearchSortMode) =>
    mode === 'relevance' ? t('cmdk.filter.sortRelevance') : t('cmdk.filter.sortNewest');

  const moreItems = useMemo<DropdownItem[]>(
    () =>
      secondaryTypes.map((type) => ({
        key: type,
        label: t(`cmdk.search.${type}`),
        onClick: () => {
          onFilterChange();
          setTypeFilter(type);
          onRestoreFocus();
        },
      })),
    [onFilterChange, onRestoreFocus, secondaryTypes, setTypeFilter, t],
  );

  const timeItems = useMemo<DropdownItem[]>(
    () =>
      TIME_RANGE_PRESETS.map((preset) => ({
        key: preset,
        label: t(TIME_RANGE_LABEL_KEY[preset] as any),
        onClick: () => {
          onFilterChange();
          setTimeRangePreset(preset);
          onRestoreFocus();
        },
      })),
    [onFilterChange, onRestoreFocus, setTimeRangePreset, t],
  );

  const sortItems = useMemo<DropdownItem[]>(
    () => [
      {
        key: 'recent',
        label: t('cmdk.filter.sortNewest'),
        onClick: () => {
          onFilterChange();
          setSortMode('recent');
          onRestoreFocus();
        },
      },
      {
        key: 'relevance',
        label: t('cmdk.filter.sortRelevance'),
        onClick: () => {
          onFilterChange();
          setSortMode('relevance');
          onRestoreFocus();
        },
      },
    ],
    [onFilterChange, onRestoreFocus, setSortMode, t],
  );

  return (
    <div aria-label={t('cmdk.filter.all')} role="toolbar" {...stylex.props(styles.bar)}>
      <div {...stylex.props(styles.chips)}>
        {primaryTypes.map((type) => {
          const isActive = typeFilter === type;
          return (
            <button
              aria-pressed={isActive}
              key={type ?? 'all'}
              type="button"
              {...stylex.props(styles.chip, isActive && styles.chipActive)}
              onMouseDown={keepInputFocus}
              onClick={() => {
                if (isActive) return;
                onFilterChange();
                setTypeFilter(type);
                onRestoreFocus();
              }}
            >
              {getTypeLabel(type)}
            </button>
          );
        })}

        {secondaryTypes.length > 0 && (
          <DropdownMenu
            items={moreItems}
            placement="bottomLeft"
            portalProps={portalProps}
            positionerProps={MENU_POSITIONER_PROPS}
          >
            <button
              type="button"
              {...stylex.props(styles.chip, Boolean(activeSecondaryType) && styles.chipActive)}
              onMouseDown={keepInputFocus}
            >
              <span>
                {activeSecondaryType ? getTypeLabel(activeSecondaryType) : t('cmdk.filter.more')}
              </span>
              <Icon icon={ChevronDownIcon} />
            </button>
          </DropdownMenu>
        )}
      </div>

      <div {...stylex.props(styles.controls)}>
        <DropdownMenu
          items={timeItems}
          placement="bottomRight"
          portalProps={portalProps}
          positionerProps={MENU_POSITIONER_PROPS}
        >
          <button
            type="button"
            {...stylex.props(styles.chip, timeRangePreset !== 'all' && styles.chipActive)}
            onMouseDown={keepInputFocus}
          >
            <Icon icon={ClockIcon} />
            <span>{getTimeLabel(timeRangePreset)}</span>
          </button>
        </DropdownMenu>

        {detectedAgentId && (
          <button
            aria-pressed={isAgentScoped}
            type="button"
            {...stylex.props(styles.chip, isAgentScoped && styles.chipActive)}
            onMouseDown={keepInputFocus}
            onClick={() => {
              onFilterChange();
              if (isAgentScoped) clearAgentScope();
              else restoreAgentScope();
              onRestoreFocus();
            }}
          >
            <Icon icon={isAgentScoped ? BotIcon : GlobeIcon} />
            <span>{isAgentScoped ? t('cmdk.filter.scopeAgent') : t('cmdk.filter.scopeAll')}</span>
          </button>
        )}

        <DropdownMenu
          items={sortItems}
          placement="bottomRight"
          portalProps={portalProps}
          positionerProps={MENU_POSITIONER_PROPS}
        >
          <button
            type="button"
            {...stylex.props(styles.chip, sortMode === 'relevance' && styles.chipActive)}
            onMouseDown={keepInputFocus}
          >
            <Icon icon={ArrowDownUpIcon} />
            <span>{getSortLabel(sortMode)}</span>
          </button>
        </DropdownMenu>
      </div>
    </div>
  );
});

FilterBar.displayName = 'CommandMenuFilterBar';

export default FilterBar;
