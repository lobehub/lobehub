import { useCallback } from 'react';

import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';

export const useOpenChatSettings = () => {
  const activeAgentId = useAgentStore((s) => s.activeAgentId);
  const navigate = useWorkspaceAwareNavigate();

  return useCallback(() => {
    if (!activeAgentId) return;

    navigate(buildAgentProfileTabPath(activeAgentId, 'character'));
  }, [activeAgentId, navigate]);
};
