import { bindFileRef } from '@/database/repositories/fileRef';
import type { LobeChatDatabase } from '@/database/type';
import type { FileRefKind, FileRefType } from '@/types/files';

import { resolveFileIdsFromUrls } from './extractFileIdsFromEditorData';

/**
 * Binds the files a saved object references by URL (a page's images, an
 * agent's avatar) to that object, once it exists. URLs in either access form
 * (`/f/{fileId}` proxy or pre-signed storage URL) resolve to the caller's files;
 * only those uploaded for this kind of ref and not yet bound are bound.
 *
 * @returns the ids that were bound
 */
export const bindReferencedFiles = async (
  db: LobeChatDatabase,
  {
    ref,
    urls,
    userId,
    workspaceId,
  }: {
    ref: { id: string; kind?: FileRefKind; type: FileRefType };
    urls: string[];
    userId: string;
    workspaceId?: string;
  },
): Promise<string[]> => {
  // Every copy behind a shared storage key: `bindFileRef` keeps only those
  // uploaded for this kind of ref and not yet bound.
  const fileIds = await resolveFileIdsFromUrls(
    urls,
    { db, userId, workspaceId },
    { everyCopy: true },
  );
  return bindFileRef(db, { fileIds, ref, userId });
};
