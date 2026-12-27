'use client';

import { ActionIcon, Flexbox } from '@lobehub/ui';
import { CheckIcon, Maximize2Icon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { buildAgentDocumentsPath } from '@/features/AgentDocumentPage/navigation';
import PortalChromeHeader from '@/features/Portal/components/Header';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { useDocumentStore } from '@/store/document';
import { editorSelectors } from '@/store/document/slices/editor';
import { useHeaderActionSize } from '@/styles/density';

import AutoSaveHint from './AutoSaveHint';
import { useResolvedAgentDocumentId, useResolvedDocumentId } from './documentViewContext';
import { useDocumentEditing } from './editingContext';
import DocumentTitle from './Header';
import { usePortalDocumentTitleState } from './titleContext';
import { usePortalDocumentHeaderActions } from './usePortalDocumentHeader';

/**
 * Expands the in-chat document portal into the full-page document route, then
 * collapses the portal so returning to chat lands on a clean conversation.
 */
const OpenAsPageAction = memo(() => {
  const headerActionSize = useHeaderActionSize(true);
  const { t } = useTranslation('chat');
  const { path } = usePortalDocumentHeaderActions();
  const navigate = useWorkspaceAwareNavigate();
  const clearPortalStack = useChatStore((s) => s.clearPortalStack);

  if (!path) return null;

  return (
    <ActionIcon
      icon={Maximize2Icon}
      size={headerActionSize}
      title={t('agentDocument.openAsPage')}
      onClick={() => {
        navigate(path);
        clearPortalStack();
      }}
    />
  );
});

/** Back to reading; shown only while the document is being edited. */
const FinishEditingAction = memo(() => {
  const headerActionSize = useHeaderActionSize(true);
  const { t } = useTranslation('chat');
  const { finishEditing } = useDocumentEditing();

  return (
    <ActionIcon
      active
      icon={CheckIcon}
      size={headerActionSize}
      title={t('agentDocument.portal.finishEditing')}
      onClick={finishEditing}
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
  const { isLoading, metaLocked } = usePortalDocumentTitleState();
  const { editing } = useDocumentEditing();
  const documentId = useResolvedDocumentId();
  const isDirty = useDocumentStore((s) => !!documentId && editorSelectors.isDirty(documentId)(s));

  // Agent documents have a documents index to land on; plain notebook
  // documents keep a non-navigating crumb label.
  const openDocumentsIndex =
    agentId && agentDocumentId ? () => navigate(buildAgentDocumentsPath(agentId)) : undefined;

  return (
    <PortalChromeHeader
      title={<DocumentTitle onOpenDocumentsIndex={openDocumentsIndex} />}
      rightExtra={
        <Flexbox horizontal align={'center'} gap={4}>
          {/* Reading saves nothing; after editing it stays until the last change is in. */}
          {!isLoading && !metaLocked && (editing || isDirty) && <AutoSaveHint />}
          {editing && <FinishEditingAction />}
          <OpenAsPageAction />
        </Flexbox>
      }
    />
  );
};

export default PortalHeader;
