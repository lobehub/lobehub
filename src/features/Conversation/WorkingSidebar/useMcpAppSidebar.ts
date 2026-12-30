import { useEffect } from 'react';

import { mcpAppActions } from '@/store/mcpApp/action';

import type { ComposerTarget } from '../types';

/** Mounted by the sidebar shell, even while its content is collapsed. */
export const useMcpAppSidebar = (target: ComposerTarget) => {
  const scope = target.writable ? target.contextKey : undefined;
  useEffect(() => {
    if (scope) return mcpAppActions.registerPanel(scope);
  }, [scope]);
};
