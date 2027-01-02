import { Suspense } from 'react';

import SurfaceSkeleton from '@/components/Skeleton/Surface';
import { ConversationHandoffTarget } from '@/features/Portal/Document/Comments/ConversationHandoffTarget';
import Portal from '@/routes/(main)/agent/features/Portal/features/Portal';
import PortalPanel from '@/routes/(main)/agent/features/Portal/features/PortalPanel';

const ChatPortal = () => {
  return (
    <Portal>
      <ConversationHandoffTarget>
        <Suspense fallback={<SurfaceSkeleton header={false} variant={'list'} />}>
          <PortalPanel mobile={false} />
        </Suspense>
      </ConversationHandoffTarget>
    </Portal>
  );
};

export default ChatPortal;
