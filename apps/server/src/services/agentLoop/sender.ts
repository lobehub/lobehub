import { AgentModel } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';

import { assertAgentRelayHop, resolveAgentSenderFromOperation } from '../aiAgent/sourceAttribution';
import type { Scope } from './state';

/** Freeze display attribution while the source is still running, even when
 * its destination is busy. The sender cannot claim a peer's agent or visitor. */
export async function resolveRelay(
  db: LobeChatDatabase,
  owner: Scope,
  destinationAgentId: string,
  sourceOperationId?: string,
) {
  if (!sourceOperationId) return;
  const { userId } = owner;
  const workspaceId = owner.workspaceId ?? undefined;
  const agentModel = new AgentModel(db, userId, workspaceId);
  const sender = await resolveAgentSenderFromOperation(sourceOperationId, {
    destinationAgentId,
    userId,
    workspaceId,
    findAgentDisplayFields: (id) => agentModel.getAgentDisplayFields(id),
    findAgentVisibility: (id) => agentModel.getAgentVisibility(id),
    findChatGroupVisibility: async (id) =>
      (await new ChatGroupModel(db, userId, workspaceId).findById(id))?.visibility ?? null,
    findOperation: (id) =>
      new AgentOperationModel(db, userId, workspaceId).findOwnOperationById(id),
    findTopic: (id) => new TopicModel(db, userId, workspaceId).findById(id),
    findTriggerHop: (params) =>
      new MessageModel(db, userId, workspaceId).findLatestUserTurnHop(params),
  });
  assertAgentRelayHop(sender);
  return sender;
}
