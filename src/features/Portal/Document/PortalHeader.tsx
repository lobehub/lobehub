'use client';

import { ActionIcon } from '@lobehub/ui';
import { Maximize2Icon, SquarePenIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { buildAgentDocumentsPath } from '@/features/AgentDocumentPage/navigation';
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
 * Opens the document as a full page, then collapses the portal so returning to chat lands on a
 * clean conversation. The panel is for reading, so for a document that can be edited this is
 * also how editing starts.
 */
const OpenAsPageAction = memo(() => {
  const headerActionSize = useHeaderActionSize(true);
  const { t } = useTranslation(['chat', 'common']);
  const { bodyEditable, isLoading } = usePortalDocumentTitleState();
  const { path } = usePortalDocumentHeaderActions();
  const navigate = useWorkspaceAwareNavigate();
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);

  if (!path || isLoading) return null;

  return (
    <ActionIcon
      icon={bodyEditable ? SquarePenIcon : Maximize2Icon}
      size={headerActionSize}
      title={bodyEditable ? t('edit', { ns: 'common' }) : t('agentDocument.openAsPage')}
      onClick={() => {
        navigate(path);
        clearPortalStack();
      }}
    />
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
      rightExtra={<OpenAsPageAction />}
      title={<DocumentTitle onOpenDocumentsIndex={openDocumentsIndex} />}
    />
  );
};

export default PortalHeader;
