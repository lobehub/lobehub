import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

type OpenAgentLibraryParams = Pick<AgentKnowledgeSpaceItem, 'agentId'> &
  Partial<Pick<AgentKnowledgeSpaceItem, 'id' | 'pending'>>;

/** Opens an agent's own knowledge base, creating it first when the agent has none yet. */
export const useOpenAgentLibrary = () => {
  const { t } = useTranslation('file');
  const navigate = useWorkspaceAwareNavigate();
  const setLibraryId = useResourceManagerStore((s) => s.setLibraryId);
  const openAgentSpace = useKnowledgeBaseStore((s) => s.openAgentSpace);
  const [openingAgentId, setOpeningAgentId] = useState<string>();

  const open = async ({ agentId, id = null, pending = false }: OpenAgentLibraryParams) => {
    if (openingAgentId) return;

    setOpeningAgentId(agentId);
    try {
      const libraryId = await openAgentSpace({ agentId, id, pending });
      setLibraryId(libraryId);
      navigate(`/resource/library/${libraryId}`);
    } catch (error) {
      console.error('Failed to open agent library:', error);
      toast.error(t('docs.library.agentSpaces.openFailed'));
    } finally {
      setOpeningAgentId(undefined);
    }
  };

  return { open, opening: !!openingAgentId, openingAgentId };
};

/** One agent's own knowledge base; `library` stays undefined until it holds something. */
export const useAgentLibrary = (agentId: string) => {
  const useFetchAgentSpaceList = useKnowledgeBaseStore((s) => s.useFetchAgentSpaceList);
  useFetchAgentSpaceList(!!agentId);
  const spaces = useKnowledgeBaseStore(knowledgeBaseSelectors.agentSpaceList);

  return { isReady: !!spaces, library: spaces?.find((space) => space.agentId === agentId) };
};
