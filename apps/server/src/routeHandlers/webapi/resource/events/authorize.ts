import type { LobeChatDatabase } from '@lobechat/database';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { AgentProviderAccountModel } from '@/database/models/agentQuota';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { TaskModel } from '@/database/models/task';
import { acceptances } from '@/database/schemas/verify';
import { isUuid } from '@/database/utils/uuid';
import { canReadAcceptance } from '@/server/routers/lambda/_helpers/acceptanceReadScope';
import { assertTopicCommentReadAccess } from '@/server/routers/lambda/_helpers/topicCommentAccess';
import { DocumentService } from '@/server/services/document';
import { assertContentsNotInRestrictedKnowledgeBase } from '@/server/services/knowledgeBaseAccess';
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
  // The acceptance's own visibility, workspace and project roles, as its bundle read applies them.
  acceptance: async ({ db, id, userId }) => {
    if (!isUuid(id)) return false;
    const acceptance = await db.query.acceptances.findFirst({ where: eq(acceptances.id, id) });
    return !!acceptance && canReadAcceptance({ serverDB: db, userId }, acceptance);
  },
  // Edit-lock viewers (`lock.changed`): whoever can see the agent, group or task in this workspace,
  // through each model's own visibility-aware ownership scope.
  agent: ({ db, id, userId, workspaceId }) =>
    new AgentModel(db, userId, workspaceId).existsById(id),
  chatGroup: async ({ db, id, userId, workspaceId }) =>
    !!(await new ChatGroupModel(db, userId, workspaceId).findById(id)),
  task: async ({ db, id, userId, workspaceId }) =>
    !!(await new TaskModel(db, userId, workspaceId).findById(id)),
  // Quota readings follow the account's visibility: public workspace accounts reach every
  // member, private ones only their owner.
  quotaAccount: async ({ db, id, userId, workspaceId }) =>
    !!(await new AgentProviderAccountModel(db, userId, workspaceId).findById(id)),
  // Workspace-scoped like findById, plus the restricted-KB guard used by direct document reads,
  // so a member denied browsing access can't subscribe or stay subscribed once access is
  // restricted. Re-run on every heartbeat, so it reads the id only, never the row or its body.
  document: async ({ db, id, userId, workspaceId }) => {
    if (!(await new DocumentService(db, userId, workspaceId).canReadDocument(id))) return false;
    try {
      await assertContentsNotInRestrictedKnowledgeBase({ serverDB: db, userId, workspaceId }, [id]);
      return true;
    } catch (error) {
      if (isHiddenError(error)) return false;
      throw error;
    }
  },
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
