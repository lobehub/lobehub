import type { ChatTopicMetadata } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { agents, messageGroups, messages, topics } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { topicOwnership, type TopicRepositoryScope } from './scope';

/**
 * Run configuration a branched topic keeps from its source. Everything else in
 * the metadata describes the source's own runs (native session ids, running
 * operation, summaries) and must not leak into the branch.
 */
const BRANCH_TOPIC_METADATA_KEYS = [
  'conversationMode',
  'boundDeviceId',
  'deviceBindingPinned',
  'heteroEffort',
  'reasoningConfig',
  'repos',
  'workingDirectory',
  'workingDirectoryConfig',
] as const satisfies readonly (keyof ChatTopicMetadata)[];

/** A copy gets an independent branch, never the source run's credentials,
 * live operation, mutable revision or scheduled work. A bound conversation
 * cannot be downgraded by copying. For an older source apply the same Agent
 * default as an explicit new topic. Read both settings in one snapshot. */
export async function readCopySource(
  tx: Pick<LobeChatDatabase, 'select'>,
  scope: TopicRepositoryScope,
  topicId: string,
) {
  const [row] = await tx
    .select({
      topic: topics,
      defaultHarness: sql<string | null>`${agents.chatConfig}->>'newTopicHarness'`,
    })
    .from(topics)
    .leftJoin(agents, and(eq(topics.agentId, agents.id), buildWorkspaceWhere(scope, agents)))
    .where(and(eq(topics.id, topicId), topicOwnership(scope)));
  if (!row) return;
  const { topic, defaultHarness } = row;
  const metadata = Object.fromEntries(
    BRANCH_TOPIC_METADATA_KEYS.filter((key) => topic.metadata?.[key] !== undefined).map((key) => [
      key,
      topic.metadata?.[key],
    ]),
  ) as ChatTopicMetadata;
  if (topic.metadata?.harness === 'go-v1' || defaultHarness === 'go-v1') metadata.harness = 'go-v1';
  return { metadata, topic };
}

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

/** Complete earlier exchanges with parallel results outside the parent chain.
 * A fork at a call or one of its results ends there, even if the source now
 * has more results. A chained result must never extend that boundary. */
export function selectPrefix(
  rows: readonly { id: string; parentId: string | null; role: string }[],
  messageId: string,
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const keep = new Set<string>();
  const earlierAssistants = new Set<string>();
  let pastBoundary = false;
  let id: string | null | undefined = messageId;
  while (id && !keep.has(id)) {
    // A raw parent can refer to a different topic or owner.
    const ancestor = byId.get(id);
    if (!ancestor) break;
    keep.add(ancestor.id);
    // Walking backwards, the trailing tool rows belong to the boundary call.
    if (pastBoundary && ancestor.role === 'assistant') earlierAssistants.add(ancestor.id);
    if (ancestor.role !== 'tool') pastBoundary = true;
    id = ancestor.parentId;
  }
  for (const row of rows) {
    if (row.role === 'tool' && row.parentId && earlierAssistants.has(row.parentId))
      keep.add(row.id);
  }
  return keep;
}
