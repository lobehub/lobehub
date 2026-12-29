'use client';

import { HotkeyScopeEnum } from '@lobechat/const/hotkeys';
import { createModal } from '@lobehub/ui';
import { memo } from 'react';
import { HotkeysProvider } from 'react-hotkeys-hook';

import { PageAgentPanelOverrideProvider } from '@/features/PageEditor/RightPanel/OverrideContext';
import PageExplorer from '@/features/PageExplorer';

import DocumentModalHeader from './Header';

interface DocumentModalContentProps {
  documentId: string;
}

const DocumentModalContent = memo<DocumentModalContentProps>(({ documentId }) => {
  return (
    // ModalHost renders above the route-level HotkeysProvider, so give the
    // modal its own Files scope so Mod+F and document hotkeys work inside it.
    <HotkeysProvider initiallyActiveScopes={[HotkeyScopeEnum.Files]}>
      <PageAgentPanelOverrideProvider defaultExpand={false}>
        <PageExplorer fullWidthHeader header={<DocumentModalHeader />} pageId={documentId} />
      </PageAgentPanelOverrideProvider>
    </HotkeysProvider>
  );
});

DocumentModalContent.displayName = 'DocumentModalContent';

export const createDocumentModal = (documentId: string) =>
  createModal({
    content: <DocumentModalContent documentId={documentId} />,
    footer: null,
    maskClosable: true,
    styles: {
      content: {
        display: 'flex',
        height: '92vh',
        minHeight: 0,
        overflow: 'hidden',
        padding: 0,
      },
    },
    width: 'min(95vw, 1600px)',
  });
