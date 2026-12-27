'use client';

import { CUSTOM_DOCUMENT_FILE_TYPE, DERIVED_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';
import { useEffect, useLayoutEffect } from 'react';
import { useSearchParams } from 'react-router';

import { isPdfFile } from '@/features/FileViewer/fileType';
import { documentSelectors, useFileStore } from '@/store/file';

import { useResourceManagerStore } from '../store';

/**
 * Used for initial loading only, handle URL like:
 *
 * /resource/drive?file=xxxxxx
 *
 * `pathFileId` is the item a route path names (`/resource/file/:id`,
 * `/resource/library/:id/{docs,file}/:itemId`,
 * `/resource/page/:id`); it wins over the `?file=` query.
 *
 * `pathIsPage` marks a path only pages link to (`/resource/page/:id`; files
 * open under `/resource/file/:id`). It opens the page editor before the first
 * paint; every other item waits for its row to tell a page from a PDF or
 * another file. Library `docs/:itemId` paths are chosen by the `docs_` id
 * prefix alone, so they keep waiting for the row.
 */
export const useInitFileCheck = (pathFileId?: string | null, pathIsPage = false) => {
  const [searchParams] = useSearchParams();
  const [setMode, setCurrentViewItemId, mode, currentViewItemId] = useResourceManagerStore((s) => [
    s.setMode,
    s.setCurrentViewItemId,
    s.mode,
    s.currentViewItemId,
  ]);

  const fileId = pathFileId ?? searchParams.get('file');

  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data: fileData, isLoading } = useFetchKnowledgeItem(fileId || undefined);
  const documentData = useFileStore(documentSelectors.getDocumentById(fileId || undefined));

  // Claim the item before the first paint, so the host can hold its skeleton
  // instead of painting the Docs home under an item URL while the row loads
  // (an IndexedDB read or the network). A page path needs no row at all.
  useLayoutEffect(() => {
    if (!fileId) return;
    setCurrentViewItemId(fileId);
    if (pathIsPage) setMode('page');
  }, [pathIsPage, fileId]);

  useEffect(() => {
    if (fileId) {
      if (pathIsPage) return;

      if (fileData || documentData) {
        const isPDF =
          isPdfFile({
            fileName: fileData?.name,
            fileType: fileData?.fileType,
            path: fileData?.url,
          }) ||
          isPdfFile({
            fileName: documentData?.filename,
            fileType: documentData?.fileType,
            path: documentData?.source,
          });

        // A transcript also gives its video a docs_ id. Keep the native player for that file.
        const isPage =
          !isPDF &&
          !isTranscriptVideo(fileData?.fileType) &&
          (fileData?.sourceType === DERIVED_DOCUMENT_SOURCE_TYPE ||
            fileData?.fileType === CUSTOM_DOCUMENT_FILE_TYPE ||
            !!documentData);

        setMode(isPage ? 'page' : 'editor');
      }
    } else {
      setMode('explorer');
      setCurrentViewItemId(undefined);
    }
  }, [fileId, fileData, documentData, pathIsPage]);

  /** The lookup settled without a row (deleted, or no access): no viewer will open. */
  const isItemMissing = !!fileId && !pathIsPage && !isLoading && !fileData && !documentData;

  /**
   * A path item is claimed but its viewer has not opened yet. The host renders
   * the route skeleton instead of its base view (Docs home, library explorer),
   * which would otherwise flash under the item URL. Going back clears the id,
   * so the base view renders at once there; a missing item falls back to it.
   */
  const isOpeningItem =
    !!pathFileId && mode === 'explorer' && currentViewItemId === pathFileId && !isItemMissing;

  return { isItemMissing, isOpeningItem };
};
