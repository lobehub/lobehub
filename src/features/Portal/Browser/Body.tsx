import { cssVar, Flexbox } from '@lobehub/ui';
import { lazy, memo, Suspense } from 'react';

import SkeletonBar from '@/components/Skeleton/Bar';
import { useDelayedVisible } from '@/components/Skeleton/Delayed';
import WebPageSketch from '@/components/Skeleton/Sketch/WebPage';
import type { ComposerTarget } from '@/features/Conversation/types/composerTarget';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { PortalViewType } from '@/store/chat/slices/portal/initialState';

const BrowserPane = lazy(() => import('@/features/Conversation/WorkingSidebar/Browser'));

// The Portal sits beside a host's own composer, not inside a conversation, so the
// screenshot and element-pick actions have nowhere to send their result.
const NO_COMPOSER: ComposerTarget = { reason: 'no-composer', writable: false };

/** The toolbar's place and a page under it, while the pane's own code is on its way. */
const BrowserLoading = () => {
  const visible = useDelayedVisible();
  if (!visible) return null;
  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      <Flexbox
        horizontal
        align={'center'}
        gap={16}
        height={56}
        paddingInline={24}
        style={{ borderBlockEnd: `1px solid ${cssVar.colorBorderSecondary}`, flex: 'none' }}
      >
        {[0, 1, 2].map((key) => (
          <SkeletonBar height={16} key={key} width={16} />
        ))}
        <SkeletonBar height={32} />
      </Flexbox>
      <WebPageSketch />
    </Flexbox>
  );
};

const Body = memo(() => {
  const view = useChatStore(chatPortalSelectors.browserPortal);
  const replacePortalView = useChatStore((s) => s.replacePortalView);

  if (!view) return null;

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      <Suspense fallback={<BrowserLoading />}>
        <BrowserPane
          composerTarget={NO_COMPOSER}
          key={view.sessionId}
          request={view.request ?? null}
          sessionId={view.sessionId}
          onRequestConsumed={() =>
            replacePortalView({ sessionId: view.sessionId, type: PortalViewType.Browser })
          }
        />
      </Suspense>
    </Flexbox>
  );
});

export default Body;
