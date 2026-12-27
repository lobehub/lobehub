'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useCallback, useEffect, useState } from 'react';

import NotFound from '@/components/404';
import AsyncError from '@/components/AsyncError';
import CodeEditorPane from '@/components/CodeEditorPane';
import { ArticleSkeleton } from '@/components/Skeleton';
import { EditingIndicator } from '@/features/EditLock';
import { createLockOwnerId } from '@/features/PageEditor/useDocumentLock';
import { useDocumentStore } from '@/store/document';

import { useHighlightSave } from './useHighlightSave';
import { useSourceFileLock } from './useSourceFileLock';

interface SourceEditorProps {
  documentId: string;
  readOnly?: boolean;
}

/**
 * A source file (`config.yaml`, `run.py`) as code. The rich editor reads its text as Markdown and
 * saves it back rewritten, so no surface may open one there. Key it by document.
 */
const SourceEditor = memo<SourceEditorProps>(({ documentId, readOnly }) => {
  const useFetchDocumentDetail = useDocumentStore((s) => s.useFetchDocumentDetail);
  const { data: detail, error, mutate } = useFetchDocumentDetail(documentId);

  // Nothing to edit until the text is here: an empty editor would save over it.
  if (!detail) {
    if (error) return <AsyncError error={error} variant={'page'} onRetry={() => void mutate()} />;
    if (detail === null) return <NotFound />;
    return (
      <Flexbox padding={24}>
        <ArticleSkeleton rows={8} />
      </Flexbox>
    );
  }

  return (
    <LoadedSourceEditor
      content={detail.content ?? ''}
      documentId={documentId}
      filename={detail.filename ?? ''}
      readOnly={readOnly}
      shared={!!detail.workspaceId && detail.visibility !== 'private'}
      updatedAt={detail.updatedAt}
    />
  );
});

SourceEditor.displayName = 'SourceEditor';

interface LoadedSourceEditorProps extends SourceEditorProps {
  content: string;
  filename: string;
  shared: boolean;
  updatedAt?: Date;
}

const LoadedSourceEditor = memo<LoadedSourceEditorProps>(
  ({ content, documentId, filename, readOnly, shared, updatedAt }) => {
    const [lockOwnerId] = useState(() => createLockOwnerId(documentId, false));
    const beginDocumentDetailPatch = useDocumentStore((s) => s.beginDocumentDetailPatch);
    // Captured when the save starts, so a save that settles after an account /
    // workspace switch never lands in the new identity's replica.
    const onSaveStart = useCallback(() => {
      const commit = beginDocumentDetailPatch(documentId);
      return (saved: string, savedAt?: string) =>
        commit({ content: saved, ...(savedAt ? { updatedAt: new Date(savedAt) } : {}) });
    }, [documentId, beginDocumentDetailPatch]);

    const { editingValue, handleChange, handleSave } = useHighlightSave({
      content,
      documentId,
      lockOwnerId: shared ? lockOwnerId : undefined,
      onSaveStart,
      updatedAt,
    });

    const { editable, holderId, pending } = useSourceFileLock({
      documentId,
      isDirty: editingValue !== content,
      ownerId: lockOwnerId,
      readOnly,
      shared,
    });

    // Mirror the live buffer into the document store so consumers outside this
    // component (the portal menu's Export) read the text currently on screen,
    // not the last persisted SWR copy. `addDocument` upserts: the highlight
    // editor path never goes through `useFetchDocument`, so the record may not
    // exist yet. `lastSavedContent` stays at the persisted value so this mirror
    // never marks the document dirty or triggers a save on its own.
    const dispatchDocument = useDocumentStore((s) => s.internal_dispatchDocument);
    const docExists = useDocumentStore((s) => !!s.documents[documentId]);
    useEffect(() => {
      dispatchDocument(
        docExists
          ? { id: documentId, type: 'updateDocument', value: { content: editingValue } }
          : {
              id: documentId,
              type: 'addDocument',
              value: { content: editingValue, lastSavedContent: content, sourceType: 'notebook' },
            },
      );
    }, [content, dispatchDocument, docExists, documentId, editingValue]);

    return (
      <>
        {(holderId || pending) && (
          <Flexbox paddingBlock={8} paddingInline={16}>
            <EditingIndicator holderId={holderId} pending={pending} />
          </Flexbox>
        )}
        <CodeEditorPane
          showStatusBar
          filePath={filename}
          readOnly={!editable}
          value={editingValue}
          onChange={handleChange}
          onSave={editable ? handleSave : undefined}
        />
      </>
    );
  },
);

LoadedSourceEditor.displayName = 'LoadedSourceEditor';

export default SourceEditor;
