import { type FileListItem } from '@/types/files';

/** A list item for a file that is only known by its name and link. */
export const toFileItem = (
  id: string,
  { name, url }: { name: string; url: string },
): FileListItem => {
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
