import { fileManagerSelectors, useFileStore } from '@/store/file';

export const useChunkFile = (fileId?: string | null) => {
  const listed = useFileStore(fileManagerSelectors.getFileByChunkTargetId(fileId));
  // Cross-folder search hits may be absent from the list or have no cached playback URL.
  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data } = useFetchKnowledgeItem(listed?.url ? undefined : (fileId ?? undefined));

  return data ?? listed;
};
