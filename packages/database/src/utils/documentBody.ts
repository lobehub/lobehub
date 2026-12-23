import { idGenerator } from './idGenerator';

/**
 * Copies a body stored in object storage under `sourceKey` to the copy's own
 * prefix and returns the copy's key and size. The database package has no
 * object-storage access, so the server passes this in.
 */
export type CopyStoredDocumentBody = (
  sourceKey: string,
  targetDocumentId: string,
) => Promise<{ bodyBytes: number; bodyKey: string }>;

export interface DocumentBodyCopyOptions {
  copyStoredBody?: CopyStoredDocumentBody;
}

interface SourceBody {
  bodyKey?: string | null;
  editorData?: Record<string, any> | null;
}

/**
 * The body columns for a copy of `source`. A body in object storage is copied
 * under a freshly minted document id, returned as `id`, so the copy never
 * points into the source's prefix: deleting the source deletes that prefix.
 */
export const copiedDocumentBody = async (
  source: SourceBody,
  options?: DocumentBodyCopyOptions,
): Promise<{
  bodyBytes?: number;
  bodyKey?: string;
  editorData: Record<string, any> | null | undefined;
  id?: string;
}> => {
  if (!source.bodyKey) return { editorData: source.editorData };
  if (!options?.copyStoredBody) {
    throw new Error('Copying a document whose body is in object storage needs copyStoredBody');
  }

  const id = idGenerator('documents', 16);
  return { ...(await options.copyStoredBody(source.bodyKey, id)), editorData: null, id };
};

/**
 * The body columns for writing `editorData` inline. Clears any key the row had,
 * which would otherwise still be read in preference to a `NULL` body.
 */
export const inlineDocumentBody = (editorData: Record<string, any> | null) => ({
  bodyBytes: null,
  bodyKey: null,
  editorData,
});
