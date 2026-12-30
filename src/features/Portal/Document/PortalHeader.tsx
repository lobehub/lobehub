'use client';

import { ActionIcon } from '@lobehub/ui';
import { Maximize2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { buildAgentDocumentsPath } from '@/features/AgentDocumentPage/navigation';
import { withReadingView } from '@/features/PageEditor/readingView';
import StartEditingButton from '@/features/PageEditor/StartEditingButton';
import PortalChromeHeader from '@/features/Portal/components/Header';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { useHeaderActionSize } from '@/styles/density';

import { useResolvedAgentDocumentId } from './documentViewContext';
import DocumentTitle from './Header';
import { usePortalDocumentTitleState } from './titleContext';
import { usePortalDocumentHeaderActions } from './usePortalDocumentHeader';

/**
 * The panel is for reading. Both actions leave it for the document's full page: one keeps reading
 * there, the other edits. They collapse the portal so returning to chat lands on a clean
 * conversation.
 */
const FullPageActions = memo(() => {
  const headerActionSize = useHeaderActionSize(true);
  const { t } = useTranslation('chat');
  const { bodyEditable, isLoading } = usePortalDocumentTitleState();
  const { path } = usePortalDocumentHeaderActions();
  const navigate = useWorkspaceAwareNavigate();
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);

  if (!path || isLoading) return null;

  const open = (to: string) => {
    navigate(to);
    clearPortalStack();
  };

  return (
    <>
      {bodyEditable && <StartEditingButton onClick={() => open(path)} />}
      <ActionIcon
        icon={Maximize2Icon}
        size={headerActionSize}
        title={t('agentDocument.openAsPage')}
        onClick={() => open(withReadingView(path))}
      />
    </>
  );
});

const PortalHeader = () => {
  const agentId = useAgentStore((s) => s.activeAgentId);
  // Discriminate on the resolved agent-documents binding, not `agentId` alone:
  // a plain notebook document can be open while an agent happens to be active,
  // and that agent's index is not this document's home.
  const agentDocumentId = useResolvedAgentDocumentId();
  const navigate = useWorkspaceAwareNavigate();

  // Agent documents have a documents index to land on; plain notebook
  // documents keep a non-navigating crumb label.
  const openDocumentsIndex =
    agentId && agentDocumentId ? () => navigate(buildAgentDocumentsPath(agentId)) : undefined;

  return (
    <PortalChromeHeader
      rightExtra={<FullPageActions />}
      title={<DocumentTitle onOpenDocumentsIndex={openDocumentsIndex} />}
    />
  );
};

export default PortalHeader;
