import { and, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';

import { ChatGroupModel } from '../../models/chatGroup';
import { RESERVED_BUILTIN_AGENT_SLUGS } from '../../models/chatGroup/constants';
import type { ChatGroupItem, FileItem } from '../../schemas';
import { agents } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { loopDeleteFilter } from '../../utils/loopDeletion';
import {
  type AgentStorageReleaseOptions,
  AgentStorageReleaseRepository,
} from '../agentStorageRelease';
import type { AgentGroupScope } from './scope';

type GroupDeletionOptions = Pick<AgentStorageReleaseOptions, 'removeGlobalFile'>;

/**
 * Builtin agents (Inbox, the agent builders, …) are provisioned per user and
 * are `virtual` like a group's own members, so `owned` on a malformed
 * junction row would be enough to take one down with a group. Their reserved
 * slugs are the one thing that always tells them apart — a cheap belt to the
 * `owned` braces, on a delete whose blast radius is somebody's Inbox.
 *
 * The storage only those agents held is released with them; the returned
 * files' objects are the caller's to remove after commit.
 */
const deleteOwnedMemberAgents = async (
  scope: AgentGroupScope,
  executor: LobeChatDatabase,
  agentIds: string[],
  options: GroupDeletionOptions,
): Promise<{ deletedIds: string[]; releasedFiles: FileItem[] }> => {
  if (agentIds.length === 0) return { deletedIds: [], releasedFiles: [] };

  const deletable = and(
    inArray(agents.id, agentIds),
    eq(agents.virtual, true),
    // A NULL slug predates slug generation and is not a builtin;
    // `NOT IN` alone would evaluate to NULL and skip those rows.
    or(isNull(agents.slug), notInArray(agents.slug, RESERVED_BUILTIN_AGENT_SLUGS)),
  );
  const targets = await executor.select({ id: agents.id }).from(agents).where(deletable);

  const { releasedFiles, result } = await new AgentStorageReleaseRepository(
    executor,
    scope.userId,
    scope.workspaceId,
  ).deleteAgents(
    targets.map((row) => row.id),
    async () =>
      executor
        .delete(agents)
        .where(await loopDeleteFilter(executor as Transaction, agents, deletable))
        .returning({ id: agents.id }),
    options,
  );

  return { deletedIds: result.map((row) => row.id), releasedFiles };
};

/**
 * Delete a group together with the agents that only existed to serve it.
 * The group (chat-group aggregate) and its owned member agents (agent
 * aggregate) go in one transaction: a cleanup that can be interrupted between
 * the two statements is a leak with extra steps.
 *
 * Returns the deleted owned-agent ids so callers can report them, and the
 * files those agents alone held, whose stored objects the caller removes
 * after commit.
 */
export const deleteGroupWithOwnedAgents = async (
  scope: AgentGroupScope,
  id: string,
  options: GroupDeletionOptions = {},
): Promise<{ deletedOwnedAgentIds: string[]; group: ChatGroupItem; releasedFiles: FileItem[] }> =>
  scope.db.transaction(async (trx) => {
    const executor = trx as LobeChatDatabase;
    const groupModel = new ChatGroupModel(executor, scope.userId, scope.workspaceId);
    // Collect BEFORE the delete: the junction rows cascade away with the
    // group, taking the only record of which agents were group-owned.
    const ownedAgentIds = await groupModel.findOwnedMemberAgentIds([id]);
    const group = await groupModel.delete(id);
    const { deletedIds, releasedFiles } = await deleteOwnedMemberAgents(
      scope,
      executor,
      ownedAgentIds,
      options,
    );

    return { deletedOwnedAgentIds: deletedIds, group, releasedFiles };
  });

/**
 * Delete every group in scope together with the agents they own. Returns the
 * files those agents alone held; the caller removes their objects after commit.
 */
export const deleteAllGroupsWithOwnedAgents = async (
  scope: AgentGroupScope,
  options: GroupDeletionOptions = {},
): Promise<{ releasedFiles: FileItem[] }> =>
  scope.db.transaction(async (trx) => {
    const executor = trx as LobeChatDatabase;
    const groupModel = new ChatGroupModel(executor, scope.userId, scope.workspaceId);
    const groupIds = await groupModel.findIdsInScope();
    const ownedAgentIds = await groupModel.findOwnedMemberAgentIds(groupIds);

    await groupModel.deleteAll();
    const { releasedFiles } = await deleteOwnedMemberAgents(
      scope,
      executor,
      ownedAgentIds,
      options,
    );
    return { releasedFiles };
  });
