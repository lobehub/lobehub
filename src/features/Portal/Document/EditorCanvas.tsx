'use client';

import type { IEditor } from '@lobehub/editor';
import { memo } from 'react';

import { EditorCanvas as SharedEditorCanvas } from '@/features/EditorCanvas';

import { useAnnotateItem } from './Annotation/useAnnotateItem';
import { useResolvedDocumentId } from './documentViewContext';
import { useDocumentEditing } from './editingContext';

const EditorCanvas = memo<{ editor: IEditor }>(({ editor }) => {
  const documentId = useResolvedDocumentId();
  const { editing } = useDocumentEditing();
  const annotateItem = useAnnotateItem(editor, documentId);

  return (
    <SharedEditorCanvas
      documentId={documentId}
      editable={editing}
      editor={editor}
      readonlySelectionItems={annotateItem}
      sourceType="notebook"
      suspendSave={!editing}
    />
  );
});

export default EditorCanvas;
