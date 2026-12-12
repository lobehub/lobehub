import { type PropsWithChildren, type ReactNode } from 'react';

export interface WorkspaceContextSlotProps extends PropsWithChildren {
  /**
   * Placeholder a business implementation shows while it blocks children to
   * resolve the workspace context. Pass one that matches the page's own chrome;
   * the default implementation never blocks, so it ignores this.
   */
  fallback?: ReactNode;
}

export default function WorkspaceContextSlot({ children }: WorkspaceContextSlotProps) {
  return children;
}
