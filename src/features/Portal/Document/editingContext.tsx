'use client';

import { createContext, type PropsWithChildren, use, useCallback, useMemo, useState } from 'react';

import { useDocumentStore } from '@/store/document';
import { editorSelectors } from '@/store/document/slices/editor';

import { useResolvedDocumentId } from './documentViewContext';

interface DocumentEditing {
  /** False while reading, which is how every document opens. */
  editing: boolean;
  finishEditing: () => void;
  startEditing: () => void;
}

const DocumentEditingContext = createContext<DocumentEditing | null>(null);

/** Whether the panel's document is being edited; another document opens for reading again. */
export const DocumentEditingProvider = ({ children }: PropsWithChildren) => {
  const documentId = useResolvedDocumentId();
  const [editingId, setEditingId] = useState<string>();

  const startEditing = useCallback(() => setEditingId(documentId), [documentId]);
  const finishEditing = useCallback(() => {
    setEditingId(undefined);
    // Don't leave the last keystrokes to the autosave timer. The header keeps showing the save
    // state until they are in.
    const store = useDocumentStore.getState();
    if (documentId && editorSelectors.isDirty(documentId)(store))
      void store.performSave(documentId, undefined, { saveSource: 'autosave' });
  }, [documentId]);

  const editing = !!documentId && editingId === documentId;
  const value = useMemo(
    () => ({ editing, finishEditing, startEditing }),
    [editing, finishEditing, startEditing],
  );
  return <DocumentEditingContext value={value}>{children}</DocumentEditingContext>;
};

export const useDocumentEditing = (): DocumentEditing => {
  const value = use(DocumentEditingContext);
  if (!value) throw new Error('useDocumentEditing must be used in the Document Wrapper');
  return value;
};
