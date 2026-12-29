import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';

import { assertTopicCommentReadAccess } from '@/server/routers/lambda/_helpers/topicCommentAccess';
import { DocumentService } from '@/server/services/document';
import type { ResourceRef, ResourceType } from '@/server/services/resourceEvents';

interface ReadCheckInput {
  db: LobeChatDatabase;
  id: string;
  userId: string;
  workspaceId: string;
}

type ReadCheck = (input: ReadCheckInput) => Promise<boolean>;

const isHiddenError = (error: unknown) =>
  error instanceof TRPCError && ['FORBIDDEN', 'NOT_FOUND'].includes(error.code);

/**
 * Who may hear a resource's events: the same people who may read it. A type joins the generic
 * stream once its read rule is written here; until then its events have no client.
 */
const READ_CHECKS: Partial<Record<ResourceType, ReadCheck>> = {
  // findById is workspace-scoped, so a member can't subscribe to a document outside their scope.
  document: async ({ db, id, userId, workspaceId }) =>
    Boolean(await new DocumentService(db, userId, workspaceId).getDocumentById(id)),
  topic: async ({ db, id, userId, workspaceId }) => {
    try {
      await assertTopicCommentReadAccess({
        db,
        hideExistence: true,
        topicId: id,
        userId,
        workspaceId,
      });
      return true;
    } catch (error) {
      if (isHiddenError(error)) return false;
      throw error;
    }
  },
};

/** The resource the query names, when its type has a read rule; else undefined. */
export const parseStreamableRef = (type: string | null, id: string | null) => {
  if (!type || !id || !Object.hasOwn(READ_CHECKS, type)) return;
  return { id, type: type as ResourceType } satisfies ResourceRef;
};

export const canReadResource = (ref: ResourceRef, input: Omit<ReadCheckInput, 'id'>) =>
  READ_CHECKS[ref.type]!({ ...input, id: ref.id });
