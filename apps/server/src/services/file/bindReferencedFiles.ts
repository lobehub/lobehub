import { bindFileOwner } from '@/database/repositories/fileOwner';
import type { LobeChatDatabase } from '@/database/type';
import type { FileOwnerKind, FileOwnerType } from '@/types/files';

import { resolveFileIdsFromUrls } from './extractFileIdsFromEditorData';

/**
 * Binds the files a saved object references by URL (a page's images, an
 * agent's avatar) to that object, once it exists. URLs in either access form
 * (`/f/{fileId}` proxy or pre-signed storage URL) resolve to the caller's files;
 * only those uploaded for this kind of owner and not yet bound are bound.
 *
 * @returns the ids that were bound
 */
export const bindReferencedFiles = async (
  db: LobeChatDatabase,
  {
    owner,
    urls,
    userId,
    workspaceId,
  }: {
    owner: { id: string; kind?: FileOwnerKind; type: FileOwnerType };
    urls: string[];
    userId: string;
    workspaceId?: string;
  },
): Promise<string[]> => {
  const fileIds = await resolveFileIdsFromUrls(urls, { db, userId, workspaceId });
  return bindFileOwner(db, { fileIds, owner, userId });
};
