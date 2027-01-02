'use client';

import {
  ActionIcon,
  DropdownMenuHeader,
  DropdownMenuItem,
  DropdownMenuScrollViewport,
  Icon,
  Input,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { PinIcon, SearchIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import AsyncBoundary from '@/components/AsyncBoundary';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';
import { useDensityTokens, useInterfaceDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import { type AgentRow, useHomeAgentRows } from './useHomeAgentRows';

const MAX_LIST_HEIGHT = 360;

const styles = stylex.create({
  active: {
    // Carries the row's hover: a hovered active row still takes the hover fill.
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    backgroundImage: 'none',
  },
  empty: {
    paddingBlock: '24px',
    paddingInline: densityTokens['--lobe-density-content-gap'],

    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  header: {
    marginBlockEnd: '4px',
    padding: 0,
  },
  item: {
    cursor: 'pointer',

    display: 'flex',
    gap: '8px',
    alignItems: 'center',

    height: densityTokens['--lobe-density-row-height'],
    paddingBlock: 0,
    paddingInline: '8px',
    borderRadius: densityTokens['--lobe-density-radius'],

    backgroundColor: { 'default': null, ':hover': cssVar.colorFillSecondary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  searchBar: {
    paddingBlock: densityTokens['--lobe-density-space2xs'],
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorSplit,
  },
  // Same spec as the agent-detail SwitchPanel's section header.
  section: {
    height: densityTokens['--lobe-density-control-height'],
    paddingBlockStart: '4px',
    paddingBlockEnd: '2px',
    paddingInline: '8px',

    fontSize: '12px',
    fontWeight: 500,
    lineHeight: '20px',
    color: cssVar.colorTextSecondary,
  },
});

interface AgentListProps {
  activeAgentId: string;
  /** Thrown error from the agent-list SWR — surfaced as a failure state. */
  error?: unknown;
  onRetry?: () => void;
  onSelect: (agentId: string) => void;
}

type ListRow =
  { key: string; kind: 'section'; label: string } | { key: string; kind: 'agent'; row: AgentRow };

const toAgentRow = (row: AgentRow): ListRow => ({ key: row.id, kind: 'agent', row });
const toSectionRow = (key: string, label: string): ListRow => ({ key, kind: 'section', label });

const AgentList = memo<AgentListProps>(({ activeAgentId, error, onRetry, onSelect }) => {
  const { t } = useTranslation('common');
  const compact = useInterfaceDensity() === 'compact';
  const { controlHeight, fontSize, rowHeight } = useDensityTokens();
  const [search, setSearch] = useState('');

  const isInit = useHomeStore(homeAgentListSelectors.isAgentListInit);
  const { privateRows, showPrivateSection, workspaceRows } = useHomeAgentRows();

  const rows = useMemo<ListRow[]>(() => {
    const query = search.trim().toLowerCase();
    const match = (row: AgentRow) =>
      !query ||
      row.title.toLowerCase().includes(query) ||
      (row.subtitle ?? '').toLowerCase().includes(query);

    const privateMatches = privateRows.filter(match);
    const workspaceMatches = workspaceRows.filter(match);

    if (!showPrivateSection) return [...workspaceMatches, ...privateMatches].map(toAgentRow);

    // A section whose rows were all filtered out drops its header too — an
    // empty label above nothing reads as a bug.
    const out: ListRow[] = [];
    if (privateMatches.length > 0) {
      out.push(toSectionRow('section-private', t('navPanel.privateAgents')));
      out.push(...privateMatches.map(toAgentRow));
    }
    if (workspaceMatches.length > 0) {
      out.push(toSectionRow('section-workspace', t('navPanel.publicAgents')));
      out.push(...workspaceMatches.map(toAgentRow));
    }
    return out;
  }, [privateRows, search, showPrivateSection, t, workspaceRows]);

  // The virtual viewport needs an explicit height; clamp to the old 360px cap
  // so a long list scrolls instead of growing the popup.
  const contentHeight = rows.reduce(
    (sum, item) => sum + (item.kind === 'section' ? controlHeight : rowHeight),
    0,
  );
  const listHeight = Math.min(Math.max(contentHeight, rowHeight), MAX_LIST_HEIGHT);

  // Error gated ahead of the skeleton so a failed list fetch shows Retry instead
  // of a permanent skeleton (`isAgentListInit` only flips on success).
  return (
    <AsyncBoundary
      data={isInit ? workspaceRows : undefined}
      error={error}
      errorVariant={'block'}
      isLoading={!isInit && !error}
      loading={<SkeletonList rows={6} style={{ padding: 8 }} />}
      onRetry={onRetry}
    >
      <DropdownMenuHeader className={stylex.props(styles.header).className}>
        <div {...stylex.props(styles.searchBar)}>
          <Input
            autoFocus
            placeholder={t('navPanel.searchAgent')}
            prefix={<Icon icon={SearchIcon} />}
            size={'small'}
            style={{ paddingInline: 0 }}
            value={search}
            variant={'borderless'}
            onChange={(e) => setSearch(e.target.value)}
            // Let arrows / Esc reach the menu (they move focus into the list and
            // close it); keep plain typing from triggering menu typeahead.
            onKeyDown={(e) => {
              const isMenuKey = e.key === 'Escape' || e.key === 'ArrowDown' || e.key === 'ArrowUp';
              if (!isMenuKey) e.stopPropagation();
            }}
          />
        </div>
      </DropdownMenuHeader>
      {rows.length === 0 ? (
        <div {...stylex.props(styles.empty)}>{t('navPanel.searchResultEmpty')}</div>
      ) : (
        <DropdownMenuScrollViewport
          // virtua sizes itself on mount; remount when the filtered count changes
          // so a narrowed list never leaves stale rows undrawn.
          virtual
          key={`${rows.length}:${rowHeight}`}
          listItemHeight={rowHeight}
          style={{ height: listHeight }}
          getItemLabel={(_, index) => {
            const item = rows[index];
            return item?.kind === 'agent' ? item.row.title : undefined;
          }}
        >
          {rows.map((item) =>
            item.kind === 'section' ? (
              // `aria-disabled` keeps typeahead / Home-End from landing on a
              // header row: the virtual list skips disabled entries.
              <div aria-disabled key={item.key} {...stylex.props(styles.section)}>
                {item.label}
              </div>
            ) : (
              <DropdownMenuItem
                key={item.key}
                className={
                  stylex.props(styles.item, item.row.id === activeAgentId && styles.active)
                    .className
                }
                onClick={() => onSelect(item.row.id)}
              >
                <AgentAvatar
                  agentId={item.row.id}
                  avatar={item.row.avatar}
                  background={item.row.backgroundColor}
                  name={item.row.title}
                  shape={'square'}
                  size={compact ? 20 : 24}
                />
                <Text
                  ellipsis
                  fontSize={fontSize}
                  style={{ flex: 1 }}
                  weight={item.row.id === activeAgentId ? 600 : 500}
                  color={
                    item.row.id === activeAgentId ? cssVar.colorText : cssVar.colorTextSecondary
                  }
                >
                  {item.row.title}
                </Text>
                {item.row.pinned && (
                  <ActionIcon
                    icon={PinIcon}
                    size={12}
                    style={{ opacity: 0.5, pointerEvents: 'none' }}
                  />
                )}
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuScrollViewport>
      )}
    </AsyncBoundary>
  );
});

export default AgentList;
