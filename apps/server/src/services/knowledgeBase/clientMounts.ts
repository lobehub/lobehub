import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import {
  KnowledgeBaseApiName,
  KnowledgeBaseIdentifier,
} from '@lobechat/builtin-tool-knowledge-base';
import { normalizeBuiltinToolIdentifier, type SemanticSearchSchemaType } from '@lobechat/types';
import { eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import type { MessageModel } from '@/database/models/message';
import { messagePlugins } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { getKnowledgeBaseIdsMountedByBrowsers } from '@/server/services/knowledgeBaseAccess';

interface MountContext {
  messageModel: Pick<MessageModel, 'findById'>;
  serverDB: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

// A client-supplied library or agent ID alone cannot authorize a use-only mount.
const resolveClientToolMounts = async (
  ctx: MountContext,
  toolMessageId: string | undefined,
  restricted: string[],
  call: { kind: 'read'; fileIds: string[] } | { kind: 'search'; params: SemanticSearchSchemaType },
) => {
  const { workspaceId, userId, serverDB } = ctx;
  if (!workspaceId || !toolMessageId || !restricted.length) return [];
  const message = await ctx.messageModel.findById(toolMessageId);
  if (
    !message?.agentId ||
    message.role !== 'tool' ||
    message.workspaceId !== workspaceId ||
    message.userId !== userId
  )
    return [];
  const plugin = await serverDB.query.messagePlugins.findFirst({
    where: eq(messagePlugins.id, message.id),
  });
  if (
    !plugin?.identifier ||
    plugin.userId !== userId ||
    plugin.workspaceId !== workspaceId ||
    !plugin.arguments
  )
    return [];

  const knowledgeTool =
    normalizeBuiltinToolIdentifier(plugin.identifier) === KnowledgeBaseIdentifier;
  try {
    const args = JSON.parse(plugin.arguments);
    if (call.kind === 'read') {
      // A search receipt cannot authorize a document dump or a different batch.
      if (
        !knowledgeTool ||
        plugin.apiName !== KnowledgeBaseApiName.readKnowledge ||
        !Array.isArray(args.fileIds) ||
        args.fileIds.length !== call.fileIds.length ||
        !call.fileIds.every((id, index) => id === args.fileIds[index])
      )
        return [];
    } else {
      const { agentId, query, topK } = call.params;
      if (
        (!knowledgeTool && plugin.identifier !== AgentDocumentsIdentifier) ||
        plugin.apiName !== KnowledgeBaseApiName.searchKnowledgeBase ||
        (agentId !== undefined && agentId !== message.agentId) ||
        args.query !== query ||
        (args.topK ?? 20) !== (topK ?? 20)
      )
        return [];
    }
  } catch {
    return [];
  }
  const agentId = message.agentId;
  const agents = new AgentModel(serverDB, userId, workspaceId);
  if (!(await agents.existsById(agentId))) return [];
  const { knowledgeBases } = await agents.getAgentAssignedKnowledge(agentId);
  const enabled = new Set(knowledgeBases.filter((k) => k.enabled).map((k) => k.id));
  return getKnowledgeBaseIdsMountedByBrowsers(
    { serverDB, workspaceId },
    { agentId },
    restricted.filter((id) => enabled.has(id)),
  );
};

export const resolveClientSearchMounts = async (
  ctx: MountContext,
  input: SemanticSearchSchemaType,
  restricted: string[],
) => {
  if (input.fileIds?.length || !input.knowledgeIds?.length) return [];
  const requested = new Set(input.knowledgeIds);
  return resolveClientToolMounts(
    ctx,
    input.toolMessageId,
    restricted.filter((id) => requested.has(id)),
    { kind: 'search', params: input },
  );
};

export const resolveClientReadMounts = (
  ctx: MountContext,
  input: { fileIds: string[]; toolMessageId?: string },
  restricted: string[],
) =>
  resolveClientToolMounts(ctx, input.toolMessageId, restricted, {
    kind: 'read',
    fileIds: input.fileIds,
  });
