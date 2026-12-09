'use client';

import { Flexbox } from '@lobehub/ui';

import { CONVERSATION_MIN_WIDTH } from '@/const/layoutTokens';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';
import { useDensityTokens } from '@/styles/density';

import ArticleSkeleton from './Article';
import SkeletonBar from './Bar';

/**
 * `DEFAULT_BLOCK_ANCHOR_PADDING` of `@lobehub/editor`: the side gutter the page
 * body reserves for block handles. Copied instead of imported because route
 * skeletons stay in the entry chunk and must not pull in the editor.
 */
const BLOCK_ANCHOR_PADDING = 54;

/** Height of the invisible "Choose icon" ghost button above the title. */
const ICON_BUTTON_HEIGHT = 24;

/**
 * The page editor while the page loads: header, title and body in the same
 * places as `PageEditor` (`TitleSection` + `DocumentIdMode`'s body skeleton),
 * so the route wait, the editor's own waits and the loaded page read as one
 * continuous skeleton instead of a card that is swapped for an article.
 */
const PageEditorSkeleton = ({ chrome = 'page' }: RouteSkeletonProps) => {
  const { headerHeight } = useDensityTokens();

  return (
    <Flexbox aria-busy flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
      {chrome !== 'body' && (
        <Flexbox
          horizontal
          align={'center'}
          flex={'none'}
          height={headerHeight}
          justify={'space-between'}
          paddingInline={16}
        >
          {/* Back arrow + page title, as in `PageEditor`'s header. */}
          <Flexbox horizontal align={'center'} gap={6}>
            <SkeletonBar height={16} width={16} />
            <SkeletonBar height={20} width={200} />
          </Flexbox>
          <SkeletonBar height={28} width={96} />
        </Flexbox>
      )}
      <Flexbox width={'100%'}>
        <Flexbox
          paddingInline={16 + BLOCK_ANCHOR_PADDING}
          style={{ alignSelf: 'center' }}
          width={`min(${CONVERSATION_MIN_WIDTH}px, 100%)`}
        >
          <Flexbox gap={16} paddingBlock={16}>
            <div style={{ height: ICON_BUTTON_HEIGHT }} />
            <SkeletonBar height={44} width={320} />
          </Flexbox>
          {/* The loaded body's first line sits 10px above `DocumentIdMode`'s own
              skeleton; match the loaded page, which is what replaces this. */}
          <div style={{ paddingBlock: '14px 24px' }}>
            <ArticleSkeleton rows={8} />
          </div>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};

PageEditorSkeleton.displayName = 'PageEditorSkeleton';

export default PageEditorSkeleton;
