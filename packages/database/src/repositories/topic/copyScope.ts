import { agentHarnessMode, chooseTopicHarness, isUndecidedTopic } from '@lobechat/const/harness';
import type { ChatTopicMetadata } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

import { agents, messageGroups, messagePlugins, messages, topics } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import {
  bindsToGo,
  type FollowAgentEngine,
  lacksGo,
  newTopicRollout,
  servesGo,
  takesPartInRollout,
} from '../../utils/agentEngine';
import { idGenerator } from '../../utils/idGenerator';
import { selectInlineToolResults } from '../../utils/inlineToolResults';
import { hasGoHistory } from '../../utils/turnBranch';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { messageOwnership, topicOwnership, type TopicRepositoryScope } from './scope';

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
 * live operation, mutable revision or scheduled work. It starts on the engine
 * its source would use next, and knows whether the rollout or its user decided
 * that. For a source of the previous engine apply the same Agent default, or the
 * same share of the rollout, as an explicit new topic, when the caller can run
 * it. Read both settings in one snapshot. `id` is the one the copy has to get:
 * the share of the rollout was compared with it. */
export async function readCopySource(
  tx: Pick<LobeChatDatabase, 'select'>,
  scope: TopicRepositoryScope,
  topicId: string,
  followAgentEngine: FollowAgentEngine = false,
) {
  const [row] = await tx
    .select({
      setting: agents.chatConfig,
      topic: topics,
      bindsToGo,
      takesPartInRollout,
    })
    .from(topics)
    .leftJoin(agents, and(eq(topics.agentId, agents.id), buildWorkspaceWhere(scope, agents)))
    .where(and(eq(topics.id, topicId), topicOwnership(scope)));
  if (!row) return;
  const { topic } = row;
  const metadata = Object.fromEntries(
    BRANCH_TOPIC_METADATA_KEYS.filter((key) => topic.metadata?.[key] !== undefined).map((key) => [
      key,
      topic.metadata?.[key],
    ]),
  ) as ChatTopicMetadata;
  const id = idGenerator('topics');
  const mayFollow = servesGo() && !!followAgentEngine && !topic.groupId;
  const choice = chooseTopicHarness(row.setting, topic);
  const last = topic.metadata?.harnessUpgrade;
  if (!lacksGo() && choice.harness === 'go-v1') {
    metadata.harness = 'go-v1';
    if (choice.by === 'rollout') metadata.harnessUpgrade = last;
  } else if (mayFollow && row.bindsToGo) metadata.harness = 'go-v1';
  else if (mayFollow && row.takesPartInRollout && isUndecidedTopic(row.setting, topic))
    Object.assign(metadata, newTopicRollout(followAgentEngine, id));
  // Its user left the Go engine. No share brings the copy there again.
  else if (last?.to === 'legacy' && choice.by === 'topic' && !agentHarnessMode(row.setting))
    metadata.harnessUpgrade = last;
  // Only a copy for the Go engine knows whether its device was picked by hand.
  if (metadata.harness !== 'go-v1') delete metadata.deviceBindingPinned;
  /** Whether its messages are copied as those of the Go engine, also into a topic of the other one. */
  const copiesGo = metadata.harness === 'go-v1' || (!lacksGo() && hasGoHistory(topic.metadata));
  return { copiesGo, id, metadata, topic };
}

export type CopySource = NonNullable<Awaited<ReturnType<typeof readCopySource>>>;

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
  hasPlugin?: boolean;
  id: string;
  parentId: string | null;
  role: string;
  threadId: string | null;
  toolCallId?: string | null;
  tools?: unknown;
};

/** Only prefix selection needs call references. Keep arguments, results
 * and message bodies inside the database, including for large histories. */
export function readCopyRows(
  tx: Pick<LobeChatDatabase, 'select'>,
  scope: TopicRepositoryScope,
  topicId: string,
  prefix: boolean,
) {
  const query = tx
    .select({
      id: messages.id,
      parentId: messages.parentId,
      role: messages.role,
      threadId: messages.threadId,
      ...(prefix && {
        hasPlugin: sql<boolean>`${messagePlugins.id} is not null`,
        toolCallId: sql<
          string | null
        >`case when ${buildWorkspaceWhere(scope, messagePlugins)} then ${messagePlugins.toolCallId} end`,
        tools: sql<unknown>`case when ${messages.role} = 'assistant' and jsonb_typeof(${messages.tools}) = 'array'
        then (select jsonb_agg(jsonb_build_object(
          'id', _call -> 'id', 'result_msg_id', _call -> 'result_msg_id'
        )) from jsonb_array_elements(${messages.tools}) as _call)
        end`,
      }),
    })
    .from(messages);
  return (prefix ? query.leftJoin(messagePlugins, eq(messagePlugins.id, messages.id)) : query)
    .where(and(eq(messages.topicId, topicId), messageOwnership(scope)))
    .orderBy(asc(messages.createdAt), asc(messages.id));
}

/** Legacy transcripts sometimes have no plugin rows at all. Retain their
 * direct results only as transcript rows when the entire exchange is present.
 * Never infer a call ID or synthesize a plugin for these messages. */
function completeLegacyExchange(assistant: CopyRow, retained: CopyRow[], results: CopyRow[]) {
  if (
    !retained.length ||
    !Array.isArray(assistant.tools) ||
    assistant.tools.length !== results.length
  )
    return false;
  const ids = new Set<string>();
  for (const call of assistant.tools) {
    if (typeof call?.id !== 'string' || !call.id || call.result_msg_id || ids.has(call.id))
      return false;
    ids.add(call.id);
  }
  return results.every((row) => row.parentId === assistant.id && !row.hasPlugin);
}

/** The ancestors of a message and every result below one of them, as the
 * previous engine branches a conversation. */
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

/** Complete earlier exchanges with parallel results outside the parent chain.
 * A fork at a call or one of its results ends there, even if the source now
 * has more results. A chained result must never extend that boundary. */
export function selectPrefix(rows: readonly CopyRow[], messageId: string) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map<string, CopyRow[]>();
  for (const row of rows) {
    if (row.role !== 'tool' || !row.parentId || byId.get(row.parentId)?.threadId !== row.threadId)
      continue;
    const list = children.get(row.parentId);
    if (list) list.push(row);
    else children.set(row.parentId, [row]);
  }
  const keep = new Set<string>();
  const earlier: CopyRow[] = [];
  let pastBoundary = false;
  let id: string | null | undefined = messageId;
  let child: CopyRow | undefined;
  while (id && !keep.has(id)) {
    // A raw parent can refer to a different topic or owner.
    const ancestor = byId.get(id);
    if (!ancestor) break;
    keep.add(ancestor.id);
    // A continuation's source is itself a boundary in the parent thread.
    if (child && child.threadId !== ancestor.threadId) pastBoundary = false;
    if (pastBoundary && ancestor.role === 'assistant') earlier.push(ancestor);
    if (ancestor.role !== 'tool') pastBoundary = true;
    child = ancestor;
    id = ancestor.parentId;
  }
  for (const assistant of earlier) {
    const direct = children.get(assistant.id);
    if (!direct) continue;
    // Every tool has a single parent. Walking down from an assistant keeps
    // the candidate sets disjoint and cannot enter a detached tool cycle.
    const results = [...direct];
    for (const row of results) {
      for (const result of children.get(row.id) ?? []) results.push(result);
    }
    const retained = results.filter((row) => keep.has(row.id));
    const extra = completeLegacyExchange(assistant, retained, results)
      ? results
      : selectInlineToolResults({ ...assistant, tools: assistant.tools }, retained, results);
    for (const row of extra) keep.add(row.id);
  }
  return keep;
}
