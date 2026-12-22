import { and, eq, isNull, sql } from 'drizzle-orm';

import { ThreadModel } from '@/database/models/thread';
import { messages, threads } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

import { resolveNewThread } from '../aiAgent/pipeline/newThread';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { revoked, type Scope } from './state';

export function visibleThread(scope: Scope, topicId: string) {
  return and(
    eq(threads.topicId, topicId),
    notTrashed(threads.isDeleted),
    scope.workspaceId
      ? eq(threads.workspaceId, scope.workspaceId)
      : and(isNull(threads.workspaceId), eq(threads.userId, scope.userId)),
  );
}

export async function readThread(
  db: LobeChatDatabase,
  scope: Scope,
  topicId: string,
  threadId: string,
) {
  const [thread] = await db
    .select({
      id: threads.id,
      parent: threads.parentThreadId,
      source: threads.sourceMessageId,
      type: threads.type,
    })
    .from(threads)
    .where(and(eq(threads.id, threadId), visibleThread(scope, topicId)));
  if (!thread) revoked();
  return thread;
}

/** Only a verified branch point can grant access to a parent thread.
 * Use the same transaction as the command and the two new messages. */
export async function createTurnThread(
  db: LobeChatDatabase,
  scope: Scope,
  params: InternalExecAgentParams,
) {
  const topicId = params.appContext?.topicId;
  const branch = params.appContext?.newThread;
  if (!topicId || !branch || params.appContext?.threadId || params.createdThreadId) revoked();
  if (branch.parentThreadId) await readThread(db, scope, topicId, branch.parentThreadId);
  if (branch.sourceMessageId) {
    const [source] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.id, branch.sourceMessageId),
          eq(messages.topicId, topicId),
          notTrashed(messages.isDeleted),
          branch.parentThreadId
            ? eq(messages.threadId, branch.parentThreadId)
            : isNull(messages.threadId),
          scope.workspaceId
            ? eq(messages.workspaceId, scope.workspaceId)
            : and(isNull(messages.workspaceId), eq(messages.userId, scope.userId)),
        ),
      )
      .for('share');
    if (!source) revoked();
  } else if (branch.type !== 'standalone') revoked();
  const { createdThreadId } = await resolveNewThread(
    {
      threadModel: new ThreadModel(db, scope.userId, scope.workspaceId ?? undefined),
    },
    params,
  );
  if (!createdThreadId) revoked();
  return createdThreadId;
}

export function allowedParent(
  parent: { id: string; threadId: string | null },
  threadId?: string | null,
  branch?: Awaited<ReturnType<typeof readThread>>,
) {
  if ((threadId ?? null) === parent.threadId) return true;
  return (
    !!branch &&
    (branch.type === 'continuation' || branch.type === 'standalone') &&
    branch.source === parent.id &&
    branch.parent === parent.threadId
  );
}

/** A continuation can cross only at the recorded source of the selected
 * branch. A standalone source is terminal, even if it was a tool result.
 * The same query rechecks each parent thread, topic and actor. It also
 * handles old first rows which never persisted the implicit source link. */
export function threadedSpine(
  scope: Scope & { topicId: string },
  threadId: string,
  head: string,
  limit: number,
  extended: boolean,
) {
  const messageScope = and(
    eq(messages.topicId, scope.topicId),
    notTrashed(messages.isDeleted),
    scope.workspaceId
      ? eq(messages.workspaceId, scope.workspaceId)
      : and(isNull(messages.workspaceId), eq(messages.userId, scope.userId)),
  );
  const threadJoin = sql`LEFT JOIN ${threads} ON ${threads.id}=${messages.threadId} AND ${visibleThread(scope, scope.topicId)}`;
  const parent = sql`CASE
  WHEN ${threads.type} IN ('standalone','continuation') THEN coalesce(${messages.parentId},${threads.sourceMessageId})
  WHEN ${threads.type} IN ('isolation','eval') AND ${messages.parentId}=${threads.sourceMessageId} THEN NULL
  ELSE ${messages.parentId} END`;
  const edge = sql`${messages.threadId},${threads.type},${threads.sourceMessageId},${threads.parentThreadId}`;
  const crossed = sql`${messages.threadId} IS DISTINCT FROM chain.thread_id`;
  return sql`WITH RECURSIVE chain(id,parent_id,kind,depth,path,thread_id,mode,source_id,source_thread) AS (
   SELECT ${messages.id},${parent},${messages.role},1,ARRAY[${messages.id}],${edge}
     FROM ${messages} ${threadJoin}
     WHERE ${messageScope} AND ${messages.id}=${head} AND ${threads.id}=${threadId}
   UNION ALL
   SELECT ${messages.id},CASE WHEN chain.mode='standalone' AND ${crossed} THEN NULL ELSE ${parent} END,
     ${messages.role},chain.depth+1,chain.path||${messages.id},${edge}
     FROM chain JOIN ${messages} ON ${messages.id}=chain.parent_id ${threadJoin}
     WHERE ${messageScope} AND NOT ${messages.id}=ANY(chain.path)
       AND (${messages.threadId} IS NULL OR ${threads.id} IS NOT NULL)
       AND (NOT (${crossed}) OR (
         chain.mode IN ('standalone','continuation') AND chain.source_id=${messages.id}
         AND chain.source_thread IS NOT DISTINCT FROM ${messages.threadId}
       ))
       AND (chain.depth<${limit} OR (${extended} AND chain.kind='tool' AND ${messages.role} IN ('tool','assistant')))
   ) SELECT id,parent_id FROM chain`;
}
