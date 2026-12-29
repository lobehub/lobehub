import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, isNull } from 'drizzle-orm';

import { workspaceMembers } from '@/database/schemas';

/**
 * Who a change notice goes to. Notices carry no data, so telling someone who cannot read the
 * resource leaks nothing beyond "something of this kind changed"; still, keep each kind as narrow
 * as the readers of the data it announces.
 */
export type Recipients =
  /** These users, as given. */
  | { userIds: string[] }
  /** Every active member of the workspace, plus any extra ids. */
  | { db: LobeChatDatabase; userIds?: string[]; workspaceId: string };

const workspaceMemberIds = async (db: LobeChatDatabase, workspaceId: string) => {
  const rows = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), isNull(workspaceMembers.deletedAt)));
  return rows.map((row) => row.userId);
};

/** Resolve recipients to distinct, non-empty user ids. Rejects when a lookup fails. */
export const resolveRecipients = async (to: Recipients): Promise<string[]> => {
  const ids =
    'workspaceId' in to
      ? [...(await workspaceMemberIds(to.db, to.workspaceId)), ...(to.userIds ?? [])]
      : to.userIds;
  return [...new Set(ids.filter(Boolean))];
};
