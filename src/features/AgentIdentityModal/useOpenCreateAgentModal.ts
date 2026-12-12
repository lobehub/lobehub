import { useCallback } from 'react';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';

import { resolveCreatedAgentPath } from './createDevice';
import { openCreateAgentIdentityModal, type OpenCreateAgentIdentityModalOptions } from './index';

export type OpenCreateAgentModalParams = Pick<
  OpenCreateAgentIdentityModalOptions,
  'boundDevice' | 'groupId' | 'onClosed' | 'visibility'
>;

/**
 * Opens the create-agent form from anywhere — the command menu, the desktop
 * File menu, or a surface outside `AgentModalProvider`. The modal renders in the
 * global ModalHost, so the caller may unmount (the command menu closes) while
 * it stays open; the new agent lands on its chat, or on its profile when it
 * has no device to run on.
 */
export const useOpenCreateAgentModal = () => {
  const navigate = useWorkspaceAwareNavigate();
  const { allowed: canCreate } = usePermission('create_content');

  return useCallback(
    (params?: OpenCreateAgentModalParams) => {
      if (!canCreate) return;

      return openCreateAgentIdentityModal({
        ...params,
        onCreated: (agentId, { device }) => navigate(resolveCreatedAgentPath(agentId, device)),
      });
    },
    [canCreate, navigate],
  );
};
