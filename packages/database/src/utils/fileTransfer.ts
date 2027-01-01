import { VIDEO_TRANSCRIPT_MIME_TYPES } from '@lobechat/utils/isChunkingUnsupported';
import { and, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';

import { files } from '../schemas';

// Tasks and timed chunks stay in the source scope. Let the destination reindex manually.
export const buildFileTransferUpdate = (target: { userId: string; workspaceId: string | null }) => {
  const scopeChanged = target.workspaceId
    ? sql`${files.workspaceId} IS DISTINCT FROM ${target.workspaceId}`
    : or(isNotNull(files.workspaceId), ne(files.userId, target.userId));
  const reset = and(inArray(files.fileType, VIDEO_TRANSCRIPT_MIME_TYPES), scopeChanged);

  return {
    ...target,
    chunkTaskId: sql`CASE WHEN ${reset} THEN NULL ELSE ${files.chunkTaskId} END`,
    embeddingTaskId: sql`CASE WHEN ${reset} THEN NULL ELSE ${files.embeddingTaskId} END`,
  };
};
