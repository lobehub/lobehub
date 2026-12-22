import { useMemo } from 'react';

import {
  isPptxFile,
  useSlidesDeck,
  useSlidesEditorEnabled,
} from '@/features/SlidesEditor/useSlidesDeck';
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
 * With the slides editor on, a .pptx shows the latest version of its deck,
 * whichever of its files was opened. A file an editing session has replaced is
 * gone from the library, so a 404 is only final once the deck is unknown too.
 */
export const usePreviewFileItem = () => {
  const previewFileId = useChatStore(chatPortalSelectors.previewFileId);
  const source = useChatStore(chatPortalSelectors.previewFileSource);
  const useFetchFileItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const fetched = useFetchFileItem(source ? undefined : previewFileId);

  const slidesEnabled = useSlidesEditorEnabled();
  // A deleted file answers 404 on the first read and resolves to nothing later.
  const missing = fetched.error
    ? normalizeAsyncError(fetched.error).status === 404
    : !!previewFileId && !fetched.data && !fetched.isLoading;
  const mayBeDeck =
    slidesEnabled && !source && (missing || (!!fetched.data && isPptxFile(fetched.data)));
  const deck = useSlidesDeck(mayBeDeck ? previewFileId : undefined);

  const sourceItem = useMemo<FileListItem | undefined>(() => {
    if (!source || !previewFileId) return;
    return toFileItem(previewFileId, source);
  }, [previewFileId, source]);

  if (sourceItem) return { data: sourceItem, fromSource: true, isLoading: false } as const;

  if (mayBeDeck && deck.data) {
    const { fileId, name, url } = deck.data;
    const base = fetched.data ?? toFileItem(fileId, { name, url });
    return {
      data: { ...base, fileId, name, url },
      deckFileId: previewFileId,
      fromSource: false,
      isLoading: false,
      mutate: deck.revalidate,
    } as const;
  }

  return {
    data: fetched.data,
    error: fetched.error,
    fromSource: false,
    // The deck decides which version, name and link to show.
    isLoading: fetched.isLoading || (mayBeDeck && deck.isLoading),
    mutate: fetched.mutate,
  } as const;
};
