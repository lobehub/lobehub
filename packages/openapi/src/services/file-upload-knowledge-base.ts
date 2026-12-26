import { TRPCError } from '@trpc/server';

import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import type { LobeChatDatabase } from '@/database/type';
import { assertKnowledgeBaseBrowsable } from '@/server/services/knowledgeBaseAccess';

const namedError = (name: string, message: string) => Object.assign(new Error(message), { name });

/**
 * When an upload names a knowledge base, check it may be filed there: the
 * library must be visible to the caller, and in a workspace the caller needs
 * the access adding files to it asks for elsewhere (a `use`-only library is
 * mount-only).
 * Throws the `NotFoundError` / `AuthorizationError` shapes `BaseService` uses.
 */
export const assertKnowledgeBaseAcceptsUpload = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  { knowledgeBaseId }: { knowledgeBaseId?: string },
): Promise<void> => {
  if (!knowledgeBaseId) return;

  const knowledgeBase = await new KnowledgeBaseModel(db, userId, workspaceId).findById(
    knowledgeBaseId,
  );
  if (!knowledgeBase) throw namedError('NotFoundError', '知识库不存在或无权访问');

  try {
    await assertKnowledgeBaseBrowsable({ serverDB: db, userId, workspaceId }, knowledgeBaseId, {
      userId: knowledgeBase.userId,
      visibility: knowledgeBase.visibility ?? null,
      workspaceId: knowledgeBase.workspaceId ?? null,
    });
  } catch (error) {
    // Only a denial is the caller's fault; anything else (a failed lookup) must
    // surface as a server error so the client can retry.
    if (error instanceof TRPCError && (error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND'))
      throw namedError('AuthorizationError', '无权向该知识库添加文件');
    throw error;
  }
};
