import { and, asc, eq, inArray } from 'drizzle-orm';

import type { ChatGroupItem, FileItem } from '../../schemas';
import { agents, chatGroups, chatGroupsAgents } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { isOwnedMembership } from '../../utils/groupMembership';
import { prepareLoopDeletion } from '../../utils/loopDeletion';
import { buildWorkspaceWhere } from '../../utils/workspace';
import {
  type AgentStorageReleaseOptions,
  AgentStorageReleaseRepository,
} from '../agentStorageRelease';
import type { AgentGroupScope } from './scope';

type GroupDeletionOptions = Pick<AgentStorageReleaseOptions, 'removeGlobalFile'>;

/**
 * Lock the group before its agents, as for group transfer. A private virtual
 * member in this workspace can still be owned by the group. A referenced
 * member, builtin or malformed link into another workspace cannot be deleted.
 * Keep exactly the locked IDs through storage release and the two cascades.
 */
const deleteGroups = async (scope: AgentGroupScope, options: GroupDeletionOptions, id?: string) =>
  scope.db.transaction(async (tx) => {
    const filter = and(
      scope.groupOwnership(),
      id === undefined ? undefined : eq(chatGroups.id, id),
    );
    const rows = await tx
      .select({ id: chatGroups.id })
      .from(chatGroups)
      .where(filter)
      .orderBy(asc(chatGroups.id))
      .for('update');
    if (id !== undefined && !rows.length) throw new Error('Chat group not found or access denied');
    const groupIds = rows.map((row) => row.id);
    if (!groupIds.length) return { deletedOwnedAgentIds: [], group: undefined, releasedFiles: [] };

    const targets = await tx
      .select({ id: agents.id })
      .from(agents)
      .innerJoin(chatGroupsAgents, eq(chatGroupsAgents.agentId, agents.id))
      .where(
        and(
          inArray(chatGroupsAgents.chatGroupId, groupIds),
          eq(agents.virtual, true),
          isOwnedMembership(),
          buildWorkspaceWhere(scope, { workspaceId: agents.workspaceId, userId: agents.userId }),
        ),
      )
      .orderBy(asc(agents.id))
      .for('update');
    const ownedIds = [...new Set(targets.map((row) => row.id))];
    await prepareLoopDeletion(tx, { groupIds });
    const remove = tx.delete(chatGroups).where(and(filter, inArray(chatGroups.id, groupIds)));
    let group: ChatGroupItem | undefined;
    if (id === undefined) await remove;
    else [group] = await remove.returning();

    const { releasedFiles, result } = await new AgentStorageReleaseRepository(
      tx as unknown as LobeChatDatabase,
      scope.userId,
      scope.workspaceId,
    ).deleteAgents(
      ownedIds,
      async () => {
        if (!ownedIds.length) return [];
        await prepareLoopDeletion(tx, { agentIds: ownedIds });
        return tx.delete(agents).where(inArray(agents.id, ownedIds)).returning({ id: agents.id });
      },
      options,
    );
    return { deletedOwnedAgentIds: result.map((row) => row.id), group, releasedFiles };
  });

/** The caller removes only these files' stored objects, after commit. */
export const deleteGroupWithOwnedAgents = async (
  scope: AgentGroupScope,
  id: string,
  options: GroupDeletionOptions = {},
): Promise<{ deletedOwnedAgentIds: string[]; group: ChatGroupItem; releasedFiles: FileItem[] }> => {
  if (!id) throw new Error('Chat group not found or access denied');
  const { group, ...result } = await deleteGroups(scope, options, id);
  return { ...result, group: group! };
};

export const deleteAllGroupsWithOwnedAgents = async (
  scope: AgentGroupScope,
  options: GroupDeletionOptions = {},
): Promise<{ releasedFiles: FileItem[] }> => {
  const { releasedFiles } = await deleteGroups(scope, options);
  return { releasedFiles };
};
