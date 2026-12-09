'use client';

import { CUSTOM_DOCUMENT_FILE_TYPE, DERIVED_DOCUMENT_SOURCE_TYPE } from '@lobechat/const';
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
  const [setMode, setCurrentViewItemId] = useResourceManagerStore((s) => [
    s.setMode,
    s.setCurrentViewItemId,
  ]);

  const fileId = pathFileId ?? searchParams.get('file');

  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data: fileData } = useFetchKnowledgeItem(fileId || undefined);
  const documentData = useFileStore(documentSelectors.getDocumentById(fileId || undefined));

  // Waiting for the row (an IndexedDB read or the network) here painted the
  // Docs home under a page URL for a few frames on every reload.
  useLayoutEffect(() => {
    if (!pathIsPage || !fileId) return;
    setCurrentViewItemId(fileId);
    setMode('page');
  }, [pathIsPage, fileId]);

  useEffect(() => {
    if (fileId) {
      if (pathIsPage) return;
      setCurrentViewItemId(fileId);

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

        const isPage =
          !isPDF &&
          (fileData?.sourceType === DERIVED_DOCUMENT_SOURCE_TYPE ||
            fileData?.fileType === CUSTOM_DOCUMENT_FILE_TYPE ||
            !!documentData);

        if (isPDF) {
          setMode('editor');
        } else if (isPage) {
          setMode('page');
        } else {
          setMode('editor');
        }
      }
    } else {
      setMode('explorer');
      setCurrentViewItemId(undefined);
    }
  }, [fileId, fileData, documentData, pathIsPage]);
};
