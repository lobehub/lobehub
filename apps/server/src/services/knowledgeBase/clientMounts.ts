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

// A client-supplied library or agent ID alone cannot authorize a use-only mount.
export const resolveClientSearchMounts = async (
  ctx: {
    serverDB: LobeChatDatabase;
    messageModel: Pick<MessageModel, 'findById'>;
    workspaceId?: string | null;
    userId: string;
  },
  input: SemanticSearchSchemaType,
  restricted: string[],
) => {
  const { workspaceId, userId, serverDB } = ctx;
  if (!workspaceId || !input.toolMessageId || input.fileIds?.length || !input.knowledgeIds?.length)
    return [];
  const message = await ctx.messageModel.findById(input.toolMessageId);
  if (
    !message?.agentId ||
    (input.agentId !== undefined && input.agentId !== message.agentId) ||
    message.role !== 'tool' ||
    message.workspaceId !== workspaceId ||
    message.userId !== userId
  )
    return [];
  const plugin = await serverDB.query.messagePlugins.findFirst({
    where: eq(messagePlugins.id, message.id),
  });
  if (
    !plugin ||
    plugin.userId !== userId ||
    plugin.workspaceId !== workspaceId ||
    !plugin.identifier ||
    (plugin.identifier !== AgentDocumentsIdentifier &&
      normalizeBuiltinToolIdentifier(plugin.identifier) !== KnowledgeBaseIdentifier) ||
    plugin.apiName !== KnowledgeBaseApiName.searchKnowledgeBase ||
    !plugin.arguments
  )
    return [];
  try {
    const args = JSON.parse(plugin.arguments);
    if (args.query !== input.query || (args.topK ?? 20) !== (input.topK ?? 20)) return [];
  } catch {
    return [];
  }
  const agentId = message.agentId;
  const agents = new AgentModel(serverDB, userId, workspaceId);
  if (!(await agents.existsById(agentId))) return [];
  const { knowledgeBases } = await agents.getAgentAssignedKnowledge(agentId);
  const enabled = new Set(knowledgeBases.filter((k) => k.enabled).map((k) => k.id));
  const requested = new Set(input.knowledgeIds);
  return getKnowledgeBaseIdsMountedByBrowsers(
    { serverDB, workspaceId },
    { agentId },
    restricted.filter((id) => requested.has(id) && enabled.has(id)),
  );
};
