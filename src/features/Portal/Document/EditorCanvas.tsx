'use client';

import type { IEditor } from '@lobehub/editor';
import { memo } from 'react';

import { EditorCanvas as SharedEditorCanvas } from '@/features/EditorCanvas';

import { useAnnotateItem } from './Annotation/useAnnotateItem';
import { useResolvedDocumentId } from './documentViewContext';

const EditorCanvas = memo<{ editor: IEditor }>(({ editor }) => {
  const documentId = useResolvedDocumentId();
  const annotateItem = useAnnotateItem(editor, documentId);

  return (
    // The panel is for reading; the full page edits.
    <SharedEditorCanvas
      suspendSave
      documentId={documentId}
      editable={false}
      editor={editor}
      readonlySelectionItems={annotateItem}
      sourceType="notebook"
    />
  );
});

export default EditorCanvas;
