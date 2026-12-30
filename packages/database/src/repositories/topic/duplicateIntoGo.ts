import { type DBMessageItem, ThreadStatus } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

import { messages, threads, topics } from '../../schemas';
import type { Transaction } from '../../type';
import { insertInBatches, splitCrossBatchSelfReferences } from '../../utils/batchInsert';
import { COPIED_TOPIC_USAGE_RESET } from '../../utils/copiedTranscript';
import { copyMessagesInDatabase, type IdPair } from '../../utils/copyMessagesInDatabase';
import { idGenerator } from '../../utils/idGenerator';
import { withoutBranch } from '../../utils/turnBranch';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import { type CopySource, pruneCopiedGroups, readCopyRows, selectPrefix } from './copyScope';
import { parentsFirst } from './parentsFirst';
import type { TopicRepositoryScope } from './scope';

/**
 * A copied thread starts free: the turn that owns the branch of the original
 * stays there. So does a run that is still going. Its operation id would let a
 * stop in the copy reach the original.
 */
const copiedThreadState = ({ metadata, status }: typeof threads.$inferSelect) => {
  const free = withoutBranch(metadata);
  if (status !== ThreadStatus.Processing) return { metadata: free, status };
  if (!free) return { metadata: free, status: ThreadStatus.Cancel };
  const { operationId: _running, ...kept } = free;
  return { metadata: kept, status: ThreadStatus.Cancel };
};

/** Copy the complete topic or one visible prefix of a topic the Go engine wrote in, or will. A fork flattens the
 * selected chain onto its new main branch. A full copy preserves subtopics
 * with independent identifiers so deleting either side cannot cascade. */
export const duplicateIntoGoTopic = async (
  tx: Transaction,
  scope: TopicRepositoryScope,
  { topic: originalTopic, metadata }: CopySource,
  newTitle?: string,
  options?: { upToMessageId?: string },
) => {
  const topicId = originalTopic.id;
  const copiedAt = new Date();
  const [topic] = await tx
    .insert(topics)
    .values(
      buildWorkspacePayload(
        { userId: scope.userId, workspaceId: scope.workspaceId },
        {
          ...originalTopic,
          ...COPIED_TOPIC_USAGE_RESET,
          metadata,
          clientId: null,
          completedAt: null,
          historySummary: null,
          status: 'active' as const,
          createdAt: copiedAt,
          id: idGenerator('topics'),
          title: newTitle || originalTopic.title,
          updatedAt: copiedAt,
        },
      ),
    )
    .returning();

  const anchor = options?.upToMessageId;
  const rows = await readCopyRows(tx, scope, topicId, !!anchor);
  const keep = anchor ? selectPrefix(rows, anchor) : undefined;
  if (keep && !keep.size)
    throw new Error(`Message with id ${anchor} not found in topic ${topicId}`);

  const originalThreads = anchor
    ? []
    : await tx.query.threads.findMany({
        where: and(eq(threads.topicId, topicId), buildWorkspaceWhere(scope, threads)),
      });
  const threadMap = new Map(
    originalThreads.map((thread) => [thread.id, idGenerator('threads', 16)]),
  );
  const selected = rows.filter((row) =>
    keep ? keep.has(row.id) : !row.threadId || threadMap.has(row.threadId),
  );
  const messageIdPairs: IdPair[] = parentsFirst(selected).map((row) => [
    row.id,
    idGenerator('messages'),
  ]);
  const messageMap = new Map(messageIdPairs);
  if (originalThreads.length) {
    const { rows: copies, fixups } = splitCrossBatchSelfReferences(
      originalThreads.map((thread) => ({
        ...thread,
        ...copiedThreadState(thread),
        clientId: null,
        id: threadMap.get(thread.id)!,
        topicId: topic.id,
        userId: scope.userId,
        workspaceId: scope.workspaceId ?? null,
        parentThreadId: thread.parentThreadId
          ? (threadMap.get(thread.parentThreadId) ?? null)
          : null,
        sourceMessageId: thread.sourceMessageId
          ? (messageMap.get(thread.sourceMessageId) ?? null)
          : null,
      })),
      ['parentThreadId'],
    );
    await insertInBatches(copies, (batch) => tx.insert(threads).values(batch));
    for (const patch of fixups)
      await tx.update(threads).set(patch.patch).where(eq(threads.id, patch.id));
  }

  await copyMessagesInDatabase({
    agentIdExpr: sql`${messages.agentId}`,
    childScope: (table) => buildWorkspaceWhere(scope, table),
    executor: tx,
    goTopicIds: [topicId],
    groupId: originalTopic.groupId,
    messageIdPairs,
    targetIdExpr: sql`${messages.targetId}`,
    targetUserId: scope.userId,
    targetWorkspaceId: scope.workspaceId ?? null,
    threadIdPairs: [...threadMap.entries()],
    topicIdPairs: [[topicId, topic.id]],
    topicCopy: { copiedAt, sessionId: topic.sessionId },
  });
  if (keep) await pruneCopiedGroups(tx, topic.id);

  const copied = await tx
    .select()
    .from(messages)
    .where(eq(messages.topicId, topic.id))
    .orderBy(asc(messages.createdAt));
  return { messages: copied as DBMessageItem[], topic };
};
