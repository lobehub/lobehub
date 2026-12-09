'use client';

import { Flexbox } from '@lobehub/ui';

import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens } from '@/styles/density';

import SkeletonBar from './Bar';

/**
 * The rules sheet while its rows load: the column header and a few rule rows.
 * The page renders it under its own title row, so it continues the route
 * skeleton below.
 */
export const MemoryRulesBodySkeleton = () => (
  <Flexbox aria-busy gap={8}>
    <SkeletonBar height={32} />
    {Array.from({ length: 6 }).map((_, i) => (
      <SkeletonBar height={44} key={i} />
    ))}
  </Flexbox>
);

/**
 * Memory → rules: header, the title row with its two actions, and the sheet,
 * in the page's full-width container.
 */
const MemoryRulesSkeleton = ({ chrome = 'page' }: RouteSkeletonProps) => {
  const { controlHeight } = useDensityTokens();

  return (
    <Flexbox aria-busy flex={1} height={'100%'}>
      {/* Bare, like the page's: it hides while the left panel is open. */}
      {chrome !== 'body' && <NavHeader />}
      <Flexbox height={'100%'} style={{ overflow: 'hidden' }} width={'100%'}>
        <WideScreenContainer fullWidth gap={18} paddingBlock={'24px 96px'} paddingInline={32}>
          <Flexbox
            horizontal
            align={'flex-start'}
            gap={16}
            justify={'space-between'}
            paddingInline={8}
          >
            <Flexbox gap={4}>
              <SkeletonBar height={36} width={120} />
              <SkeletonBar height={22} width={240} />
            </Flexbox>
            <Flexbox horizontal gap={8}>
              <SkeletonBar height={controlHeight} width={96} />
              <SkeletonBar height={controlHeight} width={96} />
            </Flexbox>
          </Flexbox>
          <MemoryRulesBodySkeleton />
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};

export default MemoryRulesSkeleton;
