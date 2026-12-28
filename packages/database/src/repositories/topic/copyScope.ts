import type { ChatTopicMetadata } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messageGroups, messages } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { messageOwnership, type TopicRepositoryScope } from './scope';

/**
 * Run configuration a branched topic keeps from its source. Everything else in
 * the metadata describes the source's own runs (native session ids, running
 * operation, summaries) and must not leak into the branch.
 */
export const BRANCH_TOPIC_METADATA_KEYS = [
  'conversationMode',
  'boundDeviceId',
  'heteroEffort',
  'reasoningConfig',
  'repos',
  'workingDirectory',
  'workingDirectoryConfig',
] as const satisfies readonly (keyof ChatTopicMetadata)[];

export async function pruneCopiedGroups(tx: Pick<LobeChatDatabase, 'execute'>, topicId: string) {
  // Keep referenced groups and their ancestor closure. Deleting an empty
  // parent would cascade into its retained descendants and their messages.
  // UNION deduplicates groups so a malformed cycle cannot recurse forever.
  await tx.execute(sql`
        with recursive retained_groups(id, parent_group_id) as (
          select ${messageGroups.id}, ${messageGroups.parentGroupId}
          from ${messageGroups}
          where ${messageGroups.topicId} = ${topicId}
            and exists (
              select 1 from ${messages} where ${messages.messageGroupId} = ${messageGroups.id}
            )
          union
          select ${messageGroups.id}, ${messageGroups.parentGroupId}
          from ${messageGroups}
          join retained_groups on ${messageGroups.id} = retained_groups.parent_group_id
          where ${messageGroups.topicId} = ${topicId}
        )
        delete from ${messageGroups}
        where ${messageGroups.topicId} = ${topicId}
          and ${messageGroups.id} not in (select id from retained_groups)
      `);
}

type CopyRow = {
  id: string;
  parentId: string | null;
  role: string;
};

export function readCopyRows(
  tx: Pick<LobeChatDatabase, 'select'>,
  scope: TopicRepositoryScope,
  topicId: string,
) {
  return tx
    .select({
      id: messages.id,
      parentId: messages.parentId,
      role: messages.role,
    })
    .from(messages)
    .where(and(eq(messages.topicId, topicId), messageOwnership(scope)));
}

/** The ancestors of a message and every result below one of them. */
export function selectAncestors(rows: readonly CopyRow[], messageId: string) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const keep = new Set<string>();
  let id: string | null | undefined = messageId;
  while (id && !keep.has(id)) {
    // Only IDs resolved inside the authorized source topic may reach the
    // copy map: a raw parent ID can refer to a different topic or owner.
    const ancestor = byId.get(id);
    if (!ancestor) break;
    keep.add(ancestor.id);
    id = ancestor.parentId;
  }
  for (const row of rows) {
    if (row.role === 'tool' && row.parentId && keep.has(row.parentId)) keep.add(row.id);
  }
  return keep;
}
