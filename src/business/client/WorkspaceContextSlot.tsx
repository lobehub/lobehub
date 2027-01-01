import { type PropsWithChildren, type ReactNode, useLayoutEffect } from 'react';

import { releaseHomeDraft } from '@/spa/homeDraft';
import { useUserStore } from '@/store/user';

export interface WorkspaceContextSlotProps extends PropsWithChildren {
  /**
   * Placeholder a business implementation shows while it blocks children to
   * resolve the workspace context. Pass one that matches the page's own chrome;
   * the default implementation never blocks, so it ignores this.
   */
  fallback?: ReactNode;
}

export default function WorkspaceContextSlot({ children }: WorkspaceContextSlotProps) {
  const ready = useUserStore((s) => s.isLoaded && s.isSignedIn && s.isUserStateInit);
  useLayoutEffect(() => {
    if (ready) return releaseHomeDraft();
  }, [ready]);
  return children;
}
