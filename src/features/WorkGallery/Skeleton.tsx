import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import ArticleSkeleton from '@/components/Skeleton/Article';
import { densityTokens } from '@/styles/density.stylex';

import { WorkGalleryGrid } from './Grid';

const styles = stylex.create({
  card: {
    aspectRatio: '0.9',
    padding: densityTokens['--lobe-density-content-gap'],
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 16,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  scroll: {
    overflowX: 'hidden',
    overflowY: 'auto',
    flex: '1',
    minHeight: 0,
    paddingBlockStart: 8,
    paddingBlockEnd: densityTokens['--lobe-density-page-padding-block-end'],
    paddingInline: densityTokens['--lobe-density-page-padding-inline'],
  },
});

/** Placeholder cards; render them inside a `WorkGalleryGrid`. */
export const WorkGalleryCardSkeletons = memo<{ count?: number }>(({ count = 8 }) =>
  Array.from({ length: count }).map((_, index) => (
    <div key={index} {...stylex.props(styles.card)}>
      <ArticleSkeleton rows={6} />
    </div>
  )),
);

WorkGalleryCardSkeletons.displayName = 'WorkGalleryCardSkeletons';

const WorkGallerySkeleton = () => (
  <Flexbox aria-busy height={'100%'}>
    <Flexbox className={stylex.props(styles.scroll).className}>
      <WorkGalleryGrid>
        <WorkGalleryCardSkeletons />
      </WorkGalleryGrid>
    </Flexbox>
  </Flexbox>
);

export default WorkGallerySkeleton;
