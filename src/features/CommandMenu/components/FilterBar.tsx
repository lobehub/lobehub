import { type DropdownItem, DropdownMenu, type DropdownMenuProps, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowDownUpIcon, CheckIcon, ChevronDownIcon, ClockIcon, GlobeIcon } from 'lucide-react';
import { memo, type MouseEvent, type RefObject, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { useFetchAgentList } from '@/hooks/useFetchAgentList';

import { useCommandMenuContext } from '../CommandMenuContext';
import { useScopedAgents } from '../hooks/useScopedAgents';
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
  agentName: {
    overflow: 'hidden',
    maxWidth: 120,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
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
  finalFocusTarget?: () => HTMLElement | false;
  onFilterChange: () => void;
  onRestoreFocus: () => void;
  portalContainer?: RefObject<HTMLElement | null>;
}

const keepInputFocus = (event: MouseEvent) => {
  event.preventDefault();
};

const FilterBar = memo<FilterBarProps>(
  ({ finalFocusTarget, onFilterChange, onRestoreFocus, portalContainer }) => {
    // Portal FilterBar dropdowns into the dialog wrapper so they share CommandMenu's
    // z-index stacking context above the overlay without triggering overlay click-to-close.
    const portalProps = useMemo(
      () => (portalContainer ? { container: portalContainer } : undefined),
      [portalContainer],
    );
    const menuPopupProps = useMemo(
      () =>
        ({
          'data-lobe-focus-ring': 'off',
          'finalFocus': finalFocusTarget,
          'style': { outline: 'none' },
        }) as DropdownMenuProps['popupProps'],
      [finalFocusTarget],
    );
    const agentMenuPopupProps = useMemo(
      () =>
        ({
          'data-lobe-focus-ring': 'off',
          'finalFocus': finalFocusTarget,
          'style': { maxHeight: 280, minWidth: 200, outline: 'none', overflowY: 'auto' as const },
        }) as DropdownMenuProps['popupProps'],
      [finalFocusTarget],
    );
    const { t } = useTranslation('common');
    const {
      activeAgentId,
      detectedAgentId,
      setScopedAgentId,
      setSortMode,
      setTimeRangePreset,
      setTypeFilter,
      sortMode,
      timeRangePreset,
      typeFilter,
    } = useCommandMenuContext();
    const { activeAgent, options: agentOptions } = useScopedAgents(activeAgentId, detectedAgentId);
    useFetchAgentList();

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
          extra: typeFilter === type ? <Icon icon={CheckIcon} /> : undefined,
          key: type,
          label: t(`cmdk.search.${type}`),
          onClick: () => {
            onFilterChange();
            setTypeFilter(type);
            onRestoreFocus();
          },
        })),
      [onFilterChange, onRestoreFocus, secondaryTypes, setTypeFilter, t, typeFilter],
    );

    const timeItems = useMemo<DropdownItem[]>(
      () =>
        TIME_RANGE_PRESETS.map((preset) => ({
          extra: timeRangePreset === preset ? <Icon icon={CheckIcon} /> : undefined,
          key: preset,
          label: t(TIME_RANGE_LABEL_KEY[preset] as any),
          onClick: () => {
            onFilterChange();
            setTimeRangePreset(preset);
            onRestoreFocus();
          },
        })),
      [onFilterChange, onRestoreFocus, setTimeRangePreset, t, timeRangePreset],
    );

    const agentItems = useMemo<DropdownItem[]>(
      () => [
        {
          extra: !activeAgentId ? <Icon icon={CheckIcon} /> : undefined,
          icon: <Icon icon={GlobeIcon} />,
          key: 'all',
          label: t('cmdk.filter.scopeAllAgents'),
          onClick: () => {
            onFilterChange();
            setScopedAgentId(undefined);
            onRestoreFocus();
          },
        },
        ...(agentOptions.length > 0 ? [{ type: 'divider' as const }] : []),
        ...agentOptions.map((agent) => ({
          extra: activeAgentId === agent.id ? <Icon icon={CheckIcon} /> : undefined,
          icon: (
            <AgentAvatar
              agentId={agent.id}
              avatar={agent.avatar}
              background={agent.backgroundColor}
              name={agent.name}
              shape="square"
              size={16}
            />
          ),
          key: agent.id,
          label: agent.isCurrent ? (
            <span>
              <span>{agent.name}</span>
              <span style={{ fontSize: 12, marginInlineStart: 6, opacity: 0.5 }}>
                {t('cmdk.filter.currentBadge')}
              </span>
            </span>
          ) : (
            agent.name
          ),
          onClick: () => {
            onFilterChange();
            setScopedAgentId(agent.id);
            onRestoreFocus();
          },
        })),
      ],
      [activeAgentId, agentOptions, onFilterChange, onRestoreFocus, setScopedAgentId, t],
    );

    const sortItems = useMemo<DropdownItem[]>(
      () => [
        {
          extra: sortMode === 'recent' ? <Icon icon={CheckIcon} /> : undefined,
          key: 'recent',
          label: t('cmdk.filter.sortNewest'),
          onClick: () => {
            onFilterChange();
            setSortMode('recent');
            onRestoreFocus();
          },
        },
        {
          extra: sortMode === 'relevance' ? <Icon icon={CheckIcon} /> : undefined,
          key: 'relevance',
          label: t('cmdk.filter.sortRelevance'),
          onClick: () => {
            onFilterChange();
            setSortMode('relevance');
            onRestoreFocus();
          },
        },
      ],
      [onFilterChange, onRestoreFocus, setSortMode, sortMode, t],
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
              popupProps={menuPopupProps}
              portalProps={portalProps}
              positionerProps={MENU_POSITIONER_PROPS}
              onOpenChangeComplete={(open) => {
                if (!open) onRestoreFocus();
              }}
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
            popupProps={menuPopupProps}
            portalProps={portalProps}
            positionerProps={MENU_POSITIONER_PROPS}
            onOpenChangeComplete={(open) => {
              if (!open) onRestoreFocus();
            }}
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

          {(detectedAgentId || agentOptions.length > 0) && (
            <DropdownMenu
              items={agentItems}
              placement="bottomRight"
              popupProps={agentMenuPopupProps}
              portalProps={portalProps}
              positionerProps={MENU_POSITIONER_PROPS}
              onOpenChangeComplete={(open) => {
                if (!open) onRestoreFocus();
              }}
            >
              <button
                aria-label={activeAgent ? activeAgent.name : t('cmdk.filter.scopeAllAgents')}
                data-testid="cmdk-agent-scope-select"
                type="button"
                {...stylex.props(styles.chip, isAgentScoped && styles.chipActive)}
                onMouseDown={keepInputFocus}
              >
                {activeAgent ? (
                  <AgentAvatar
                    agentId={activeAgent.id}
                    avatar={activeAgent.avatar}
                    background={activeAgent.backgroundColor}
                    name={activeAgent.name}
                    shape="square"
                    size={14}
                  />
                ) : (
                  <Icon icon={GlobeIcon} />
                )}
                <span {...stylex.props(styles.agentName)}>
                  {activeAgent ? activeAgent.name : t('cmdk.filter.scopeAllAgents')}
                </span>
                <Icon icon={ChevronDownIcon} />
              </button>
            </DropdownMenu>
          )}

          <DropdownMenu
            items={sortItems}
            placement="bottomRight"
            popupProps={menuPopupProps}
            portalProps={portalProps}
            positionerProps={MENU_POSITIONER_PROPS}
            onOpenChangeComplete={(open) => {
              if (!open) onRestoreFocus();
            }}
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
  },
);

FilterBar.displayName = 'CommandMenuFilterBar';

export default FilterBar;
