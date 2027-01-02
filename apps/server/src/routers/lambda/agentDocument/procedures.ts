import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { TRPCError } from '@trpc/server';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentModel } from '@/database/models/agent';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { TopicModel } from '@/database/models/topic';
import { TopicDocumentModel } from '@/database/models/topicDocument';
import type { LobeChatDatabase } from '@/database/type';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { createDocumentWorkRegistrar } from '@/server/services/agentDocuments/documentWork';
import { AgentDocumentVfsService } from '@/server/services/agentDocumentVfs';
import { AgentDocumentVfsError } from '@/server/services/agentDocumentVfs/errors';
import { emitChange, scopeRecipients } from '@/server/services/realtime';
import { SkillManagementService } from '@/server/services/skillManagement';
import { SystemAgentService } from '@/server/services/systemAgent';

import { assertCanUseWorkspaceAgent } from '../_helpers/workspaceAgentGuard';

const agentDocumentVfsErrorToTRPCCode = (
  code: AgentDocumentVfsError['code'],
): 'BAD_REQUEST' | 'CONFLICT' | 'FORBIDDEN' | 'METHOD_NOT_SUPPORTED' | 'NOT_FOUND' => {
  switch (code) {
    case 'CONFLICT': {
      return 'CONFLICT';
    }
    case 'FORBIDDEN': {
      return 'FORBIDDEN';
    }
    case 'METHOD_NOT_SUPPORTED': {
      return 'METHOD_NOT_SUPPORTED';
    }
    case 'NOT_FOUND': {
      return 'NOT_FOUND';
    }
    default: {
      return 'BAD_REQUEST';
    }
  }
};

export const handleAgentDocumentVfsError = (error: unknown): never => {
  if (error instanceof TRPCError) {
    throw error;
  }

  if (error instanceof AgentDocumentVfsError) {
    throw new TRPCError({
      cause: error,
      code: agentDocumentVfsErrorToTRPCCode(error.code),
      message: error.message,
    });
  }

  throw error;
};

/** Mutations that write no agent document: a chat topic lookup and an LLM-written skill summary. */
const NON_DOCUMENT_WRITES: Record<string, true> = {
  generateSkillMeta: true,
  getOrCreateChatTopic: true,
};

export const agentDocumentProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  const result = await opts.next({
    ctx: {
      agentDocumentModel: new AgentDocumentModel(ctx.serverDB, ctx.userId, wsId),
      agentDocumentService: new AgentDocumentsService(ctx.serverDB, ctx.userId, wsId),
      agentDocumentVfsService: new AgentDocumentVfsService(ctx.serverDB, ctx.userId, wsId),
      skillManagementService: new SkillManagementService(ctx.serverDB, ctx.userId, wsId),
      systemAgentService: new SystemAgentService(ctx.serverDB, ctx.userId, wsId),
      documentWorkRegistrar: createDocumentWorkRegistrar({
        db: ctx.serverDB,
        logPrefix: '[agentDocumentRouter]',
        userId: ctx.userId,
        workspaceId: wsId,
      }),
      topicModel: new TopicModel(ctx.serverDB, ctx.userId, wsId),
      topicDocumentModel: new TopicDocumentModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
  // Other devices and workspace members may list these documents; tell them to read them again.
  if (result.ok && opts.type === 'mutation' && !NON_DOCUMENT_WRITES[opts.path.split('.').at(-1)!])
    emitChange(
      REALTIME_USER_TOPICS.agentDocs,
      scopeRecipients({ db: ctx.serverDB, userId: ctx.userId, workspaceId: wsId }),
    );
  return result;
});

// Write variant gates viewers out of every agent-document mutation
// (upsert/delete/rename/copy/skill-edit, plus the VFS path-based writes).
// Read endpoints keep using `agentDocumentProcedure`.
export const agentDocumentProcedureWrite = agentDocumentProcedure.use(
  withScopedPermission('document:update'),
);

/**
 * Make sure the agent a document is about to be bound to is one the caller can
 * reach, before the insert does — otherwise a missing agent surfaces as the
 * `agent_documents.agent_id` foreign-key violation, i.e. a 500.
 *
 * Use when:
 * - A procedure writes a new `agent_documents` row for a caller-supplied agent id.
 *
 * Expects:
 * - Workspace scope: the same `use` guard agent execution runs through
 *   (`assertCanUseWorkspaceAgent`) — binding happens on behalf of a run, and a
 *   caller that may run the agent may already write into its space through the
 *   agent-document tools. Missing, trashed or other-scope agents → NOT_FOUND;
 *   private agents of another member or a view-only grant → FORBIDDEN.
 * - Personal scope: the agent must be the caller's own, non-trashed personal
 *   agent (`AgentModel.existsById`); anything else → NOT_FOUND.
 */
export const assertCanBindAgentDocument = async (params: {
  agentId: string;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}): Promise<void> => {
  const { agentId, db, userId, workspaceId } = params;

  if (workspaceId) {
    await assertCanUseWorkspaceAgent({ agentId, db, userId, workspaceId });
    return;
  }

  if (!(await new AgentModel(db, userId).existsById(agentId))) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Agent not found' });
  }
};

const AGENT_DOCUMENTS_AGENT_FK = 'agent_documents_agent_id_agents_id_fk';

/** Postgres surfaces the driver error somewhere down the `cause` chain. */
const getPostgresErrorField = (error: unknown, fields: string[]): string | undefined => {
  let current: unknown = error;

  while (current && typeof current === 'object') {
    for (const field of fields) {
      const value = (current as Record<string, unknown>)[field];
      if (typeof value === 'string') return value;
    }

    current = (current as { cause?: unknown }).cause;
  }
};

/**
 * The agent can still be purged between {@link assertCanBindAgentDocument} and
 * the insert. That lost race is the same "agent not found", not a server error.
 */
export const rethrowMissingAgentForBinding = (error: unknown): never => {
  if (
    getPostgresErrorField(error, ['code']) === '23503' &&
    getPostgresErrorField(error, ['constraint', 'constraint_name']) === AGENT_DOCUMENTS_AGENT_FK
  ) {
    throw new TRPCError({ cause: error, code: 'NOT_FOUND', message: 'Agent not found' });
  }

  throw error;
};
