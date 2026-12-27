'use client';

import { Flexbox, Skeleton } from '@lobehub/ui';

import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens, useHeaderActionSize } from '@/styles/density';

import SkeletonBar from './Bar';

/**
 * The memory pages' header with its action bar. A bare `NavHeader` hides
 * itself while the left panel is open (`getNavHeaderLeading`), but the pages
 * always pass their actions, so the skeleton passes placeholders to keep the
 * same row.
 */
export const MemoryHeaderSkeleton = () => {
  const { blockSize, size } = useHeaderActionSize();

  return (
    <NavHeader
      right={Array.from({ length: 3 }).map((_, i) => (
        <Flexbox
          align={'center'}
          flex={'none'}
          height={blockSize}
          justify={'center'}
          key={i}
          width={blockSize}
        >
          <SkeletonBar height={size} width={size} />
        </Flexbox>
      ))}
    />
  );
};

/**
 * The timeline the memory lists open in. Shared with the pages' own loading
 * state (`memory/features/Loading`), so the route wait and the data wait are
 * one skeleton.
 */
export const MemoryTimelineSkeleton = () => (
  <Flexbox gap={24} style={{ paddingBottom: 24 }}>
    {Array.from({ length: 3 }).map((_, i) => (
      <Flexbox key={i}>
        {/* `PeriodHeader`: one 22px line of text with 8px above and below. */}
        <Flexbox horizontal align={'center'} height={38} paddingBlock={8}>
          <SkeletonBar height={16} width={140} />
        </Flexbox>
        {/* `TimelineItemWrapper` indents the cards past the timeline dot. */}
        <Flexbox paddingBlock={8} style={{ paddingInlineStart: 24 }}>
          <Skeleton.Text rows={4} style={{ marginBottom: 0 }} />
        </Flexbox>
      </Flexbox>
    ))}
  </Flexbox>
);

const MemoryListPageSkeleton = ({
  chrome = 'page',
  filterRow,
}: RouteSkeletonProps & { filterRow: 'search' | 'typeAndSearch' }) => {
  const { controlHeight } = useDensityTokens();

  return (
    <Flexbox aria-busy flex={1} height={'100%'}>
      {chrome !== 'body' && <MemoryHeaderSkeleton />}
      <Flexbox height={'100%'} style={{ overflow: 'hidden' }} width={'100%'}>
        <WideScreenContainer gap={32} paddingBlock={48}>
          {filterRow === 'search' ? (
            <SkeletonBar height={controlHeight} />
          ) : (
            <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
              {/* The type tabs sit a little taller than the search bar. */}
              <SkeletonBar height={controlHeight + 6} width={218} />
              <SkeletonBar height={controlHeight} width={182} />
            </Flexbox>
          )}
          <MemoryTimelineSkeleton />
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};

/**
 * Preferences and activities: header, the full-width search bar and the
 * timeline, in the page's own container.
 */
const MemoryListSkeleton = (props: RouteSkeletonProps) => (
  <MemoryListPageSkeleton {...props} filterRow={'search'} />
);

/**
 * Identities: its filter row holds the type tabs and the search bar. The row
 * appears once the list is known, which the route loader usually seeds from
 * the local copy before the page paints.
 */
export const MemoryIdentitiesSkeleton = (props: RouteSkeletonProps) => (
  <MemoryListPageSkeleton {...props} filterRow={'typeAndSearch'} />
);

export default MemoryListSkeleton;
