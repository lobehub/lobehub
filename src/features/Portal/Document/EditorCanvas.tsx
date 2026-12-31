'use client';

import type { IEditor } from '@lobehub/editor';
import { memo } from 'react';

import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import { EditorCanvas as SharedEditorCanvas } from '@/features/EditorCanvas';
import { useDocumentComments } from '@/features/PageEditor/DocumentComments/context';
import { useAddCommentItem } from '@/features/PageEditor/EditorCanvas/useAddCommentItem';

import { useResolvedDocumentId } from './documentViewContext';

interface EditorCanvasProps {
  editor: IEditor;
  /** Shown in place of the stored body, for a document that is read in another form. */
  markdown?: string;
}

const EditorCanvas = memo<EditorCanvasProps>(({ editor, markdown }) => {
  const documentId = useResolvedDocumentId();
  const commentable = !!useDocumentComments();
  const commentItem = useAddCommentItem(editor, commentable ? documentId : undefined);

  if (markdown !== undefined)
    return (
      // Not bound to the document, so what is shown here can never be saved over it.
      <SharedEditorCanvas
        editable={false}
        editor={editor}
        editorData={{ content: markdown }}
        entityId={markdown}
        readonlySelectionItems={commentItem}
      />
    );

  return (
    // The panel is for reading; the full page edits.
    <SharedEditorCanvas
      suspendSave
      documentId={documentId}
      editable={false}
      editor={editor}
      // The panel pads the body itself.
      loading={<ArticleSketch style={{ paddingInline: 0 }} />}
      readonlySelectionItems={commentItem}
      sourceType="notebook"
    />
  );
});

export default EditorCanvas;
