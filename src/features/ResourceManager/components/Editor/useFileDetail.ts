import { useMemo } from 'react';

import { useBusinessFileEditor } from '@/business/client/hooks/useBusinessFileEditor';
import { fileManagerSelectors, useFileStore } from '@/store/file';

/**
 * The file a library page shows. One with an editor shows its latest version, whichever version the
 * link names, under the same name and download as in the chat preview.
 */
export const useFileDetail = (id?: string) => {
  const fromStore = useFileStore(fileManagerSelectors.getFileById(id));
  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data: fetched } = useFetchKnowledgeItem(id);
  const file = fromStore ?? fetched;

  const { editor, isLoading } = useBusinessFileEditor({
    file,
    // The page may name the document the file is filed under.
    fileId: file && (file.fileId ?? file.id),
    missing: false,
  });
  const name = editor?.file.name;
  const url = editor?.file.url;

  return {
    Editor: editor?.Editor,
    // Which version to show is not known before the editor answers.
    isLoading: !!file && isLoading,
    file: useMemo(() => (file && name && url ? { ...file, name, url } : file), [file, name, url]),
  };
};
