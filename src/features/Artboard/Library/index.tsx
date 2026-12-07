'use client';

import { ARTBOARD_LIST_PATH, artboardPagePath } from '@lobechat/types';
import { Button, cssVar, Empty, Flexbox, SearchBar } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { FrameIcon, SearchXIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWRInfinite from 'swr/infinite';

import AsyncBoundary from '@/components/AsyncBoundary';
import {
  RESOURCE_HOME_SECTIONS,
  ResourceSectionSkeleton,
} from '@/components/Skeleton/ResourceHome';
import NavHeader from '@/features/NavHeader';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { artboardService } from '@/services/artboard';

import { useArtboardFeature } from '../useArtboardFeature';
import Detail from './Detail';
import FilterPanel from './FilterPanel';
import { type ArtboardListFilters, facetArtboards, filterArtboards } from './filters';
import ListRow from './ListRow';

const styles = stylex.create({
  body: {
    display: 'flex',
    flex: '1',
    minHeight: 0,
  },
  list: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: 2,
    overflowY: 'auto',
    paddingBlock: 8,
    paddingInline: 12,
  },
  main: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    minWidth: 0,
  },
  toolbar: {
    flex: 'none',
    paddingBlockStart: 12,
    paddingInline: 16,
  },
});

export const ARTBOARD_LIST_SWR_KEY = ['artboard-list', ARTBOARD_LIST_PATH] as const;
// The filter counts cover the loaded pages, so a page holds as many boards as the API allows.
export const ARTBOARD_LIST_PAGE_SIZE = 200;

/**
 * Docs → Artboards: every artboard the user can reach, whether or not it
 * belongs to a project or a task. Filters on the left, the boards in the
 * middle, the selected board's preview, sharing and details on the right.
 */
const ArtboardLibrary = memo(() => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const { enabled } = useArtboardFeature();
  const [filters, setFilters] = useState<ArtboardListFilters>({ query: '' });
  const [selectedId, setSelectedId] = useState<string>();
  // A page at a time, so boards past the first page stay reachable with "Load more".
  const pages = useSWRInfinite(
    (index: number, previous: unknown[] | null) => {
      if (!enabled) return null;
      if (previous && previous.length < ARTBOARD_LIST_PAGE_SIZE) return null;
      return [...ARTBOARD_LIST_SWR_KEY, index] as const;
    },
    ([, , index]: readonly [string, string, number]) =>
      artboardService.listRecent(ARTBOARD_LIST_PAGE_SIZE, index * ARTBOARD_LIST_PAGE_SIZE),
    { revalidateFirstPage: false },
  );
  const { error, isLoading, mutate, setSize, size } = pages;
  const data = useMemo(() => pages.data?.flat(), [pages.data]);
  const lastPage = pages.data?.at(-1);
  const hasMore = !!lastPage && lastPage.length === ARTBOARD_LIST_PAGE_SIZE;
  const loadingMore = !!pages.data && pages.data.length < size;

  const facets = useMemo(() => facetArtboards(data ?? []), [data]);
  const shown = useMemo(() => filterArtboards(data ?? [], filters), [data, filters]);
  // Keep the selection while it is still in view; otherwise show the first board.
  const selected = shown.find((item) => item.id === selectedId) ?? shown[0];
  const open = (id: string) => navigate(artboardPagePath(id));

  return (
    <Flexbox height={'100%'}>
      <NavHeader
        left={<Flexbox style={{ marginLeft: 8 }}>{t('docs.section.artboards')}</Flexbox>}
        style={{ borderBottom: `1px solid ${cssVar.colorBorderSecondary}` }}
      />
      <AsyncBoundary
        data={data}
        error={error}
        isEmpty={data?.length === 0}
        isLoading={!data && (isLoading || !error)}
        loading={<ResourceSectionSkeleton {...RESOURCE_HOME_SECTIONS.libraries} />}
        empty={
          <Empty
            description={t('docs.artboards.emptyDesc')}
            icon={FrameIcon}
            title={t('docs.artboards.emptyTitle')}
          />
        }
        onRetry={() => void mutate()}
      >
        <div {...stylex.props(styles.body)}>
          <FilterPanel
            facets={facets}
            filters={filters}
            total={data?.length ?? 0}
            onChange={setFilters}
          />
          <div {...stylex.props(styles.main)}>
            <div {...stylex.props(styles.toolbar)}>
              <SearchBar
                allowClear
                placeholder={t('docs.artboards.search')}
                value={filters.query}
                variant={'filled'}
                onChange={(event) => setFilters({ ...filters, query: event.target.value })}
              />
            </div>
            <div {...stylex.props(styles.list)}>
              {shown.length === 0 ? (
                <Empty icon={SearchXIcon} title={t('docs.artboards.noMatch')} />
              ) : (
                shown.map((item) => (
                  <ListRow
                    active={item.id === selected?.id}
                    item={item}
                    key={item.id}
                    onOpen={open}
                    onSelect={setSelectedId}
                  />
                ))
              )}
              {hasMore && (
                <Flexbox align={'center'} paddingBlock={16}>
                  <Button loading={loadingMore} onClick={() => void setSize(size + 1)}>
                    {t('docs.artboards.loadMore')}
                  </Button>
                </Flexbox>
              )}
            </div>
          </div>
          <Detail item={selected} onChanged={() => mutate()} />
        </div>
      </AsyncBoundary>
    </Flexbox>
  );
});

ArtboardLibrary.displayName = 'ArtboardLibrary';

export default ArtboardLibrary;
