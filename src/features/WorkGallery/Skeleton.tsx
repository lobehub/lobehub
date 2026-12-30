import { createStaticStyles, cssVar, Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import ArticleSkeleton from '@/components/Skeleton/Article';
import { densityVars } from '@/styles/densityVars';

import { WorkGalleryGrid } from './Grid';

const styles = createStaticStyles(({ css }) => ({
  card: css`
    aspect-ratio: 0.9;
    padding: ${densityVars.contentGap};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: 16px;

    background: ${cssVar.colorBgContainer};
  `,
  scroll: css`
    overflow: hidden auto;
    flex: 1;

    min-height: 0;
    padding-block: 8px ${densityVars.pagePaddingBlockEnd};
    padding-inline: ${densityVars.pagePaddingInline};
  `,
}));

/** Placeholder cards; render them inside a `WorkGalleryGrid`. */
export const WorkGalleryCardSkeletons = memo<{ count?: number }>(({ count = 8 }) =>
  Array.from({ length: count }).map((_, index) => (
    <div className={styles.card} key={index}>
      <ArticleSkeleton rows={6} />
    </div>
  )),
);

WorkGalleryCardSkeletons.displayName = 'WorkGalleryCardSkeletons';

const WorkGallerySkeleton = () => (
  <Flexbox aria-busy height={'100%'}>
    <Flexbox className={styles.scroll}>
      <WorkGalleryGrid>
        <WorkGalleryCardSkeletons />
      </WorkGalleryGrid>
    </Flexbox>
  </Flexbox>
);

export default WorkGallerySkeleton;
