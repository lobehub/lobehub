'use client';

import type { IEditor } from '@lobehub/editor';
import type { PropsWithChildren, RefObject } from 'react';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { DocumentCommentsProvider } from '@/features/PageEditor/DocumentComments/context';
import { createStore, Provider } from '@/features/PageEditor/store';
import { useResourceEvents } from '@/features/PageEditor/useResourceEvents';

/** Comments and edits by others reach the open panel as they happen. */
const LiveUpdates = () => {
  useResourceEvents(useActiveWorkspaceId() ?? undefined);
  return null;
};

interface PanelCommentsProps {
  /** Whether the address links to a comment on this document. */
  deepLink?: boolean;
  /** Unset where the body cannot be commented on. */
  documentId?: string;
  editor: IEditor;
  scrollRef: RefObject<HTMLElement | null>;
}

/** The page editor's comments on a document that is read in the panel. */
export const PanelCommentsProvider = ({
  children,
  deepLink = false,
  documentId,
  editor,
  scrollRef,
}: PropsWithChildren<PanelCommentsProps>) => (
  <Provider
    key={documentId}
    // Open from the start: the threads of all commented runs are read ahead of a click.
    createStore={() => createStore({ commentsPanelOpen: true, documentId, editor })}
  >
    <LiveUpdates />
    <DocumentCommentsProvider
      panelAvailable
      deepLink={deepLink}
      documentId={documentId}
      paneRef={scrollRef}
    >
      {children}
    </DocumentCommentsProvider>
  </Provider>
);
