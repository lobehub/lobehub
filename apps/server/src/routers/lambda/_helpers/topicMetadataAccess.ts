import type { ChatTopicMetadata } from '@lobechat/types';
import { and, inArray } from 'drizzle-orm';

import { agents, chatGroups } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { agentParentsVisibleTo } from '@/database/utils/topicVisibility';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

interface MetadataViewer {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string | null;
}

const metadataOf = (row: object) => (row as { metadata?: ChatTopicMetadata | null }).metadata;

/** The agents a topic's credential cards and allowances name. */
const credentialAgentIds = (metadata?: ChatTopicMetadata | null): string[] => [
  ...(metadata?.credentialRequests ?? []).map(({ agentId }) => agentId),
  ...Object.keys(metadata?.credentialAllowances ?? {}),
];

/**
 * Remove from topic metadata the agents and groups the caller may not view.
 *
 * Access to a topic covers its own agent and group. Its metadata can also name others: the agent
 * or group a builder conversation configured, the agent of the topic it was opened from, and the
 * agents that asked for keys in it. In a workspace those may be another member's private ones,
 * whose ids must not be readable here.
 */
export const redactTopicMetadata = async <T extends object>(
  { db, userId, workspaceId }: MetadataViewer,
  rows: T[],
): Promise<T[]> => {
  if (!workspaceId) return rows;

  const agentIds = new Set<string>();
  const groupIds = new Set<string>();
  for (const row of rows) {
    const metadata = metadataOf(row);
    if (metadata?.editingAgentId) agentIds.add(metadata.editingAgentId);
    if (metadata?.openedBy?.agentId) agentIds.add(metadata.openedBy.agentId);
    if (metadata?.editingGroupId) groupIds.add(metadata.editingGroupId);
    for (const id of credentialAgentIds(metadata)) agentIds.add(id);
  }
  if (agentIds.size === 0 && groupIds.size === 0) return rows;

  const scope = { userId, workspaceId };
  const [visibleAgents, visibleGroups] = await Promise.all([
    agentIds.size > 0
      ? db
          .select({ id: agents.id })
          .from(agents)
          .where(
            and(
              inArray(agents.id, [...agentIds]),
              buildWorkspaceWhere(scope, agents),
              agentParentsVisibleTo(scope),
            ),
          )
      : [],
    groupIds.size > 0
      ? db
          .select({ id: chatGroups.id })
          .from(chatGroups)
          .where(and(inArray(chatGroups.id, [...groupIds]), buildWorkspaceWhere(scope, chatGroups)))
      : [],
  ]);
  const visible = new Set([...visibleAgents, ...visibleGroups].map(({ id }) => id));
  const hidden = (id?: string) => !!id && !visible.has(id);

  return rows.map((row) => {
    const metadata = metadataOf(row);
    if (!metadata) return row;
    const { editingAgentId, editingGroupId, openedBy } = metadata;
    const references = [editingAgentId, editingGroupId, openedBy?.agentId];
    if (![...references, ...credentialAgentIds(metadata)].some(hidden)) return row;

    const redacted = { ...metadata };
    if (hidden(editingAgentId)) delete redacted.editingAgentId;
    if (hidden(editingGroupId)) delete redacted.editingGroupId;
    if (openedBy && hidden(openedBy.agentId)) {
      const { agentId: _, ...rest } = openedBy;
      redacted.openedBy = rest;
    }
    if (metadata.credentialRequests) {
      redacted.credentialRequests = metadata.credentialRequests.filter(
        ({ agentId }) => !hidden(agentId),
      );
    }
    if (metadata.credentialAllowances) {
      redacted.credentialAllowances = Object.fromEntries(
        Object.entries(metadata.credentialAllowances).filter(([agentId]) => !hidden(agentId)),
      );
    }
    return { ...row, metadata: redacted };
  });
};

/**
 * Drop the metadata of other members' topics from a list that spans a whole workspace. It holds
 * the state of their runs (operation ids, which embed the agent id, and device ids), which only a
 * list of one conversation's topics has a use for.
 */
export const omitOthersTopicMetadata = <T extends object>(rows: T[], userId: string): T[] =>
  rows.map((row) =>
    (row as { userId?: string }).userId === userId ? row : { ...row, metadata: null },
  );
