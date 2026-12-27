import { Suspense } from 'react';

import SurfaceSkeleton from '@/components/Skeleton/Surface';
import { ConversationAnnotationTarget } from '@/features/Portal/Document/Annotation/ConversationAnnotationTarget';
import Portal from '@/routes/(main)/agent/features/Portal/features/Portal';
import PortalPanel from '@/routes/(main)/agent/features/Portal/features/PortalPanel';

const ChatPortal = () => {
  return (
    <Portal>
      <ConversationAnnotationTarget>
        <Suspense fallback={<SurfaceSkeleton header={false} variant={'list'} />}>
          <PortalPanel mobile={false} />
        </Suspense>
      </ConversationAnnotationTarget>
    </Portal>
  );
};

export default ChatPortal;
