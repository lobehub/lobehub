import type { DocumentSizeInfo } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';
import { DocumentService } from '@/server/services/document';
import { documentBodyBytes, measureDocumentSize } from '@/server/services/document/writeLimit';
import { getResourceMeta } from '@/server/services/resourcePermission';

/** A stored page as its size is measured: by its recorded size when it has one (an S3 body). */
export interface StoredPageForSize {
  bodyBytes?: number | null;
  content?: string | null;
  editorData?: unknown;
}

/**
 * The stored page's size against the plan it is billed to (the workspace's for a
 * workspace page). Reads no S3 body: one stored there carries its size.
 */
export const storedPageSizeOf = (
  row: StoredPageForSize,
  owner: { userId: string; workspaceId?: string | null },
): Promise<DocumentSizeInfo> =>
  measureDocumentSize({
    bodyBytes: row.bodyBytes ?? documentBodyBytes(row),
    userId: owner.userId,
    workspaceId: owner.workspaceId,
  });

/** {@link storedPageSizeOf} by id; `undefined` for a page that no longer exists. */
export const getStoredPageSize = async (
  db: LobeChatDatabase,
  documentId: string,
): Promise<DocumentSizeInfo | undefined> => {
  const meta = await getResourceMeta(db, 'document', documentId);
  if (!meta) return;
  const row = await new DocumentService(
    db,
    meta.userId,
    meta.workspaceId ?? undefined,
  ).getDocumentById(documentId);
  if (!row) return;
  return storedPageSizeOf(row, meta);
};
