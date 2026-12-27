'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens } from '@/styles/density';

import SkeletonBar from './Bar';

const styles = stylex.create({
  // Mirrors the sheet's `thead`, section header and `row` in `MemoryRules/styles.ts`.
  head: {
    borderBlockEndColor: cssVar.colorBorder,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
    paddingBlockStart: '6px',
    paddingBlockEnd: '8px',
    paddingInline: '8px',
  },
  row: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
    paddingBlock: '10px',
    paddingInline: '8px',
  },
  section: {
    marginBlockStart: '6px',
    paddingInline: '8px',
  },
});

/** Two groups of three rules, the shape a typical sheet opens with. */
const GROUPS = [3, 3];

/**
 * The rules sheet while its rows load: column header, then grouped rule rows
 * at the sheet's own row height. The page renders it under its own title row,
 * so it continues the route skeleton below.
 */
export const MemoryRulesBodySkeleton = () => {
  const { controlHeight } = useDensityTokens();

  return (
    <Flexbox aria-busy>
      <Flexbox horizontal gap={8} {...stylex.props(styles.head)}>
        <SkeletonBar height={20} width={70} />
        <SkeletonBar height={20} width={40} />
      </Flexbox>
      {GROUPS.map((rows, group) => (
        <Flexbox key={group}>
          <Flexbox
            horizontal
            align={'center'}
            gap={8}
            height={controlHeight}
            {...stylex.props(styles.section)}
          >
            <SkeletonBar height={14} width={160 + group * 24} />
          </Flexbox>
          {Array.from({ length: rows }).map((_, row) => (
            <Flexbox horizontal gap={8} key={row} {...stylex.props(styles.row)}>
              <Flexbox flex={'none'} width={22} />
              <SkeletonBar height={18} width={40} />
              <SkeletonBar height={18} width={`${36 + ((row + group) % 3) * 8}%`} />
            </Flexbox>
          ))}
        </Flexbox>
      ))}
    </Flexbox>
  );
};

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
