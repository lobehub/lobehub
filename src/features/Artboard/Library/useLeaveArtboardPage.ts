import { ARTBOARD_LIST_PATH } from '@lobechat/types';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

/** Closing an artboard's own page returns to the list. */
export const useLeaveArtboardPage = () => {
  const navigate = useWorkspaceAwareNavigate();
  return () => navigate(ARTBOARD_LIST_PATH);
};
