'use client';

import { Flexbox, Skeleton } from '@lobehub/ui';

import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';

import SkeletonBar from './Bar';

/**
 * The timeline the memory lists open in. Shared with the pages' own loading
 * state (`memory/features/Loading`), so the route wait and the data wait are
 * one skeleton.
 */
export const MemoryTimelineSkeleton = () => (
  <Flexbox gap={24} paddingBlock={24} style={{ paddingLeft: 32 }}>
    {Array.from({ length: 3 }).map((_, i) => (
      <Flexbox gap={8} key={i}>
        <Skeleton.Text fontSize={18} lineHeight={1.4} width={'30%'} />
        <Skeleton.Text rows={4} style={{ marginBottom: 0 }} />
      </Flexbox>
    ))}
  </Flexbox>
);

const MemoryListPageSkeleton = ({
  chrome = 'page',
  filterBar,
}: RouteSkeletonProps & { filterBar: boolean }) => (
  <Flexbox aria-busy flex={1} height={'100%'}>
    {chrome !== 'body' && <NavHeader />}
    <Flexbox height={'100%'} style={{ overflow: 'hidden' }} width={'100%'}>
      <WideScreenContainer gap={32} paddingBlock={48}>
        {filterBar && <SkeletonBar height={32} />}
        <MemoryTimelineSkeleton />
      </WideScreenContainer>
    </Flexbox>
  </Flexbox>
);

/**
 * A memory list page whose search bar renders from the first paint
 * (preferences, activities): header, the full-width search bar and the
 * timeline, in the page's own container.
 */
const MemoryListSkeleton = (props: RouteSkeletonProps) => (
  <MemoryListPageSkeleton {...props} filterBar />
);

/**
 * The identities page, which shows its filter row only once the list has
 * loaded (`showIdentityControls`), so its skeleton has none.
 */
export const MemoryIdentitiesSkeleton = (props: RouteSkeletonProps) => (
  <MemoryListPageSkeleton {...props} filterBar={false} />
);

export default MemoryListSkeleton;
