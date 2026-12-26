'use client';

import { useEditor } from '@lobehub/editor/react';
import { type ComponentProps, memo, useMemo } from 'react';

import { EditorCanvas as SharedEditorCanvas } from '@/features/EditorCanvas';
import { useDocumentStore } from '@/store/document';

import { usePageScrollContainer } from '../pageScrollContainer';
import { usePageVirtualization } from './usePageVirtualization';

type RoomBodyPreviewProps = Pick<
  ComponentProps<typeof SharedEditorCanvas>,
  'allowContentBleed' | 'className' | 'enableInlineMath' | 'extraPlugins' | 'placeholder' | 'style'
> & { documentId: string };

// The stored body, read-only, while the room syncs. It runs on its own editor:
// writing the row into the room's editor would add a second copy of the page.
// A long body renders virtualized, as the page itself would: on the standard
// surface a 10 MiB page froze the tab for minutes before the room answered.
const RoomBodyPreview = memo<RoomBodyPreviewProps>(({ documentId, ...canvasProps }) => {
  const editor = useEditor();
  const content = useDocumentStore((s) => s.documents[documentId]?.content);
  const storedEditorData = useDocumentStore((s) => s.documents[documentId]?.editorData);
  const editorData = useMemo(
    () => ({ content: content ?? '', editorData: storedEditorData }),
    [content, storedEditorData],
  );
  const scrollContainer = usePageScrollContainer();
  const virtualizedBody = usePageVirtualization(documentId);
  const virtualized = useMemo(
    () => (virtualizedBody ? { scrollContainer } : undefined),
    [scrollContainer, virtualizedBody],
  );

  return (
    <SharedEditorCanvas
      editable={false}
      editor={editor}
      editorData={editorData}
      entityId={documentId}
      floatingToolbar={false}
      virtualized={virtualized}
      {...canvasProps}
    />
  );
});

RoomBodyPreview.displayName = 'RoomBodyPreview';

export default RoomBodyPreview;
