import type { DBMessageItem } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

import { messages, threads, topics } from '../../schemas';
import { insertInBatches, splitCrossBatchSelfReferences } from '../../utils/batchInsert';
import { COPIED_TOPIC_USAGE_RESET } from '../../utils/copiedTranscript';
import { copyMessagesInDatabase, type IdPair } from '../../utils/copyMessagesInDatabase';
import { idGenerator } from '../../utils/idGenerator';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../../utils/workspace';
import { pruneCopiedGroups, readCopySource, selectPrefix } from './copyScope';
import { messageOwnership, type TopicRepositoryScope } from './scope';

/**
 * Order messages so every parent precedes its replies, keeping `createdAt`
 * order otherwise. Copies are inserted one by one against the parent foreign
 * key, and time alone does not guarantee it: rows written by one insert share a
 * timestamp, and imported or clock-skewed rows can run backwards.
 */
type Linked = { id: string; parentId?: string | null };

const parentsFirst = <T extends Linked>(rows: T[]): T[] => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const placed = new Set<string>();
  const ordered: T[] = [];
  for (const row of rows) {
    // Walk up to the first ancestor already placed (or the root), then place
    // the chain from the top down. A cycle stops the walk where it repeats.
    const chain: T[] = [];
    const seen = new Set<string>();
    let cursor: T | undefined = row;
    while (cursor && !placed.has(cursor.id) && !seen.has(cursor.id)) {
      const { id, parentId }: Linked = cursor;
      seen.add(id);
      chain.push(cursor);
      cursor = parentId ? byId.get(parentId) : undefined;
    }
    for (const item of chain.reverse()) {
      placed.add(item.id);
      ordered.push(item);
    }
  }
  return ordered;
};

/** Copy the complete topic or one visible prefix. A fork flattens the
 * selected chain onto its new main branch. A full copy preserves subtopics
 * with independent identifiers so deleting either side cannot cascade. */
export const duplicateTopic = async (
  scope: TopicRepositoryScope,
  topicId: string,
  newTitle?: string,
  options?: { upToMessageId?: string },
) => {
  return scope.db.transaction(async (tx) => {
    const source = await readCopySource(tx, scope, topicId);
    if (!source) throw new Error(`Topic with id ${topicId} not found`);
    const { topic: originalTopic, metadata } = source;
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

    const rows = await tx
      .select({
        id: messages.id,
        parentId: messages.parentId,
        role: messages.role,
        threadId: messages.threadId,
      })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), messageOwnership(scope)))
      .orderBy(asc(messages.createdAt), asc(messages.id));
    const anchor = options?.upToMessageId;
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
  });
};
