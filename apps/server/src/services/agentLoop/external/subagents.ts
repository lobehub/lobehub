import {
  buildFinalizedSubagentRunSnapshot,
  buildSubagentRunSnapshot,
  createSubagentRunsState,
  type MainAgentRunState,
  restoreFinalizedSubagentRun,
  restoreSubagentRun,
  type SubagentThreadMessage,
} from '@lobechat/heterogeneous-agents';
import { ThreadStatus, ThreadType } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { messageLinks as history } from '@/database/models/agentTurn/messageLinks';
import { messagePlugins, messages, threads } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';

import { fenced, type LockedTurn } from '../state';

/** A fresh reducer must recover its own children even on a different replica.
 * Use only authoritative message pointers. Fetch identifiers for the run and
 * the current assistant body, never page through unrelated parent messages or
 * rehydrate every previous tool result on the producer's transaction. */
export async function restoreExternalSubagents(
  { db, row }: LockedTurn,
  referenced: ReadonlySet<string>,
): Promise<MainAgentRunState['subagents']> {
  if (!row.topicId) fenced();
  const restored = createSubagentRunsState();
  const children = await db
    .select({
      id: threads.id,
      status: threads.status,
      parent: sql<string | null>`${threads.metadata}->>'sourceToolCallId'`,
    })
    .from(threads)
    .where(
      and(
        eq(threads.topicId, row.topicId),
        eq(threads.userId, row.userId),
        row.workspaceId ? eq(threads.workspaceId, row.workspaceId) : isNull(threads.workspaceId),
        notTrashed(threads.isDeleted),
        eq(threads.type, ThreadType.Isolation),
        sql`${threads.metadata}->>'operationId' = ${row.id}`,
        sql`coalesce(${threads.metadata}->>'sourceToolCallId', '') <> ''`,
      ),
    );
  const seen = new Set<string>();
  const selected = children.filter(({ status, parent }) => {
    if (!parent || seen.has(parent)) fenced();
    seen.add(parent);
    if (status === ThreadStatus.Processing) return true;
    restored.finalizedParents.add(parent);
    return referenced.has(parent);
  });
  if (!selected.length) return restored;

  const scope = and(
    eq(messages.topicId, row.topicId),
    eq(messages.userId, row.userId),
    row.workspaceId ? eq(messages.workspaceId, row.workspaceId) : isNull(messages.workspaceId),
    inArray(
      messages.threadId,
      selected.map(({ id }) => id),
    ),
    notTrashed(messages.isDeleted),
    sql`${messages.metadata}->>'operationId' = ${row.id}`,
  );
  const pointers = await db
    .select({
      id: messages.id,
      role: messages.role,
      threadId: messages.threadId,
      parentId: messages.parentId,
      pointer: history.id,
      tool_call_id: messagePlugins.toolCallId,
      childId: sql<
        string | null
      >`coalesce(${messages.metadata}->>'subagentMessageId',${messages.metadata}->>'heteroMessageId')`,
    })
    .from(messages)
    .leftJoin(history, and(eq(history.messageId, messages.id), eq(history.turnId, row.id)))
    .leftJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(and(scope, inArray(messages.role, ['assistant', 'tool'])));
  const byThread = new Map<string, SubagentThreadMessage[]>();
  const parents = new Set<string>();
  for (const { parentId, threadId, childId, pointer, ...message } of pointers) {
    if (!threadId || !pointer) fenced();
    const items = byThread.get(threadId) ?? [];
    items.push({ ...message, threadId, metadata: { subagentMessageId: childId } });
    byThread.set(threadId, items);
    if (message.role === 'assistant' && parentId) parents.add(parentId);
  }
  // Rows created by a batch can share a transaction timestamp. Follow the
  // parent relation, never a random-id tiebreaker, to select the live tail.
  const tails = new Map<string, SubagentThreadMessage>();
  for (const { id } of selected) {
    const items = byThread.get(id) ?? [];
    const active = items.filter((item) => item.role === 'assistant' && !parents.has(item.id));
    if (active.length !== 1) fenced();
    const [tail] = active;
    byThread.set(id, [...items.filter((item) => item !== tail), tail]);
    tails.set(tail.id, tail);
  }
  const bodies = await db
    .select({
      id: messages.id,
      content: messages.content,
      reasoning: messages.reasoning,
      tools: messages.tools,
    })
    .from(messages)
    .where(and(scope, inArray(messages.id, [...tails.keys()])));
  if (bodies.length !== tails.size) fenced();
  for (const body of bodies) {
    const tail = tails.get(body.id);
    if (!tail) fenced();
    Object.assign(tail, body);
  }

  for (const { id, status, parent } of selected) {
    if (!parent) fenced();
    const items = byThread.get(id)!;
    if (status === ThreadStatus.Processing) {
      const snapshot = buildSubagentRunSnapshot(parent, id, items);
      if (!snapshot) fenced();
      restored.runs.set(parent, restoreSubagentRun(snapshot));
    } else {
      const anchor = buildFinalizedSubagentRunSnapshot(parent, id, items);
      if (!anchor) fenced();
      restored.finalizedRuns.set(parent, restoreFinalizedSubagentRun(anchor));
    }
  }
  return restored;
}
