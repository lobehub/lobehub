'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens } from '@/styles/density';

import SkeletonBar from './Bar';

const styles = stylex.create({
  header: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});

/**
 * The file viewer while a file opens: the header of `FileEditor` (back arrow,
 * file name, actions) over an empty preview area, which shows its own spinner
 * once the file is known. Stands in for the route, the item lookup and the
 * page-agent wait, so a file URL reads as one skeleton instead of a list, then
 * an editor card, then the viewer.
 */
const FileViewerSkeleton = ({ chrome = 'page' }: RouteSkeletonProps) => {
  const { headerHeight } = useDensityTokens();

  return (
    <Flexbox aria-busy flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
      {chrome !== 'body' && (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.header).className}
          flex={'none'}
          height={headerHeight}
          justify={'space-between'}
          paddingInline={16}
        >
          <Flexbox horizontal align={'center'} gap={12}>
            <SkeletonBar height={16} width={16} />
            <SkeletonBar height={16} width={200} />
          </Flexbox>
          <Flexbox horizontal gap={8}>
            <SkeletonBar height={20} width={20} />
            <SkeletonBar height={20} width={20} />
          </Flexbox>
        </Flexbox>
      )}
    </Flexbox>
  );
};

FileViewerSkeleton.displayName = 'FileViewerSkeleton';

export default FileViewerSkeleton;
