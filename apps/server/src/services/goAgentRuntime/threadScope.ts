import { and, eq, isNull } from 'drizzle-orm';

import { ThreadModel } from '@/database/models/thread';
import { messages, threads } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

import { resolveNewThread } from '../aiAgent/pipeline/newThread';
import type { InternalExecAgentParams } from '../aiAgent/types';
import { revoked, type Scope } from './scope';

function visibleThread(scope: Scope, topicId: string) {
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
