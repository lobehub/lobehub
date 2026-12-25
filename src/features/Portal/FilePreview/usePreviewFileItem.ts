import { useMemo } from 'react';

import { useBusinessFileEditor } from '@/business/client/hooks/useBusinessFileEditor';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { useFileStore } from '@/store/file';
import { type FileListItem } from '@/types/files';

const toFileItem = (id: string, { name, url }: { name: string; url: string }): FileListItem => {
  const createdAt = new Date(0);
  return {
    chunkCount: null,
    chunkingError: null,
    createdAt,
    embeddingError: null,
    // FileViewer falls back to the name's extension when the type is empty.
    fileType: '',
    finishEmbedding: false,
    id,
    name,
    size: 0,
    sourceType: 'file',
    updatedAt: createdAt,
    url,
  };
};

/**
 * The file the FilePreview portal shows, shared by its title, body and menu.
 *
 * A view opened with a pre-resolved `source` renders from it and skips the
 * owner-scoped file fetch (the SWR key is null); every other view reads the
 * file item from the file store, all three callers sharing one request.
 *
 * A file with an editor shows its latest version unless a timestamp pins the original.
 * One that an editing session has replaced is gone from the library, so a 404
 * is only final once the editor does not know the file either.
 */
export const usePreviewFileItem = () => {
  const {
    fileId: previewFileId,
    name: previewFileName,
    source,
    videoSeek,
  } = useChatStore(chatPortalSelectors.currentFile) ?? {};
  const useFetchFileItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const fetched = useFetchFileItem(source ? undefined : previewFileId);

  // A deleted file answers 404 on the first read and resolves to nothing later.
  const missing = fetched.error
    ? normalizeAsyncError(fetched.error).status === 404
    : !!previewFileId && !fetched.data && !fetched.isLoading;
  const canEdit = !source && !videoSeek;
  const {
    editor,
    isLoading: isEditorLoading,
    Loading,
  } = useBusinessFileEditor({
    file: canEdit
      ? (fetched.data ?? (previewFileName ? { name: previewFileName } : undefined))
      : undefined,
    fileId: canEdit ? previewFileId : undefined,
    missing: canEdit && missing,
  });

  const sourceItem = useMemo<FileListItem | undefined>(() => {
    if (!source || !previewFileId) return;
    return toFileItem(previewFileId, source);
  }, [previewFileId, source]);

  if (sourceItem) return { data: sourceItem, fromSource: true, isLoading: false } as const;

  if (canEdit && editor) {
    const { fileId, name, url } = editor.file;
    const base = fetched.data ?? toFileItem(fileId, { name, url });
    return {
      data: { ...base, fileId, name, url },
      Editor: editor.Editor,
      fromSource: false,
      isLoading: false,
      mutate: editor.revalidate,
    } as const;
  }

  return {
    data: fetched.data,
    error: fetched.error,
    fromSource: false,
    // The editor decides which version, name and link to show.
    isLoading: fetched.isLoading || (canEdit && isEditorLoading),
    Loading: canEdit ? Loading : undefined,
    mutate: fetched.mutate,
  } as const;
};
