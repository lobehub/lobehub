'use client';

import { Skeleton, SkeletonAvatar, SkeletonText } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { useInterfaceDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  list: {
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: '1px',
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-section-gap'],
    paddingBlock: '20px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    width: '320px',
  },
  // Compact entity rows are 4px shorter (6px block padding), so the skeleton pitch follows.
  listCompact: { gap: '12px' },
  page: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: '40px',
    marginInline: 'auto',
    maxWidth: '720px',
    paddingBlock: '40px',
    paddingInline: '48px',
  },
  root: { display: 'flex', flex: '1', height: '100%' },
  row: {
    alignItems: 'flex-start',
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
  },
});

/**
 * Memory contexts (情境) and the per-topic entity pages: the list column and the
 * open page, in the same frame as the loaded page. The route skeleton and the
 * pages' own loading state, so a reload shows one skeleton throughout. The page
 * has no header, so neither does this.
 */
const MemoryContextsSkeleton = () => {
  const compact = useInterfaceDensity() === 'compact';

  return (
    <div aria-busy {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.list, compact && styles.listCompact)}>
        <Skeleton height={22} width={64} />
        <Skeleton height={32} radius={8} width={'100%'} />
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} {...stylex.props(styles.row)}>
            <SkeletonAvatar shape={'square'} size={24} />
            <SkeletonText fontSize={12} rows={2} width={['60%', '90%']} />
          </div>
        ))}
      </div>
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.row)}>
          <SkeletonAvatar shape={'square'} size={40} />
          <SkeletonText fontSize={20} rows={2} width={['40%', '25%']} />
        </div>
        <SkeletonText fontSize={17} rows={3} width={['15%', '100%', '70%']} />
        <SkeletonText rows={6} width={['15%', '90%', '60%', '95%', '80%', '50%']} />
      </div>
    </div>
  );
};

MemoryContextsSkeleton.displayName = 'MemoryContextsSkeleton';

export default MemoryContextsSkeleton;
