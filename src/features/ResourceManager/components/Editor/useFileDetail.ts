import { useMemo } from 'react';

import { useBusinessFileEditor } from '@/business/client/hooks/useBusinessFileEditor';
import { toFileItem } from '@/features/Portal/FilePreview/toFileItem';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { fileManagerSelectors, useFileStore } from '@/store/file';

/**
 * The file a library page shows. One with an editor shows its latest version, whichever version the
 * link names, under the same name and download as in the chat preview. The version a link names may
 * be gone from the library, so a 404 is only final once the editor does not know the file either.
 */
export const useFileDetail = (id?: string) => {
  const fromStore = useFileStore(fileManagerSelectors.getFileById(id));
  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const fetched = useFetchKnowledgeItem(id);
  const file = fromStore ?? fetched.data;
  // A deleted file answers 404 on the first read and resolves to nothing later.
  const missing =
    !!id &&
    !file &&
    (fetched.error ? normalizeAsyncError(fetched.error).status === 404 : !fetched.isLoading);

  const { editor, isLoading } = useBusinessFileEditor({
    file,
    // The page may name the document the file is filed under.
    fileId: file ? (file.fileId ?? file.id) : missing ? id : undefined,
    missing,
  });
  const latestId = editor?.file.fileId;
  const name = editor?.file.name;
  const url = editor?.file.url;

  return {
    Editor: editor?.Editor,
    // Which version to show is not known before the editor answers.
    isLoading: (!!file || missing) && isLoading,
    file: useMemo(() => {
      if (!latestId || !name || !url) return file;
      return { ...(file ?? toFileItem(latestId, { name, url })), name, url };
    }, [file, latestId, name, url]),
  };
};
