import { randomUUID } from 'node:crypto';

import { and, eq, isNull, sql } from 'drizzle-orm';

import { threads, topics } from '../schemas/topic';
import type { LobeChatDatabase } from '../type';

export type BranchOwner = { userId: string; workspaceId?: string | null };
export type BranchHead = {
  id: string;
  activeTurnId: string | null;
  generation: number;
  historyRev: number;
  tailMessageId: string | null;
};

/** Whether the topic is bound to the Go engine. The caller has checked access to it. */
export async function isLoopTopic(db: LobeChatDatabase, topicId: string) {
  const [row] = await db
    .select({ harness: sql<string | null>`${topics.metadata}->>'harness'` })
    .from(topics)
    .where(eq(topics.id, topicId));
  return row?.harness === 'go-v1';
}

export function withoutBranch<T>(value: T): T {
  if (!value || typeof value !== 'object' || !('loopBranch' in value)) return value;
  const clean = { ...value };
  delete (clean as Record<string, unknown>).loopBranch;
  return clean;
}

export function keepThreadBranch(value: unknown) {
  const plain = withoutBranch(value);
  return sql`case when coalesce(jsonb_exists(${threads.metadata}, 'loopBranch'), false)
    then ${JSON.stringify(plain ?? {})}::jsonb || jsonb_build_object('loopBranch', ${threads.metadata}->'loopBranch')
    else ${plain == null ? null : JSON.stringify(plain)}::jsonb end`;
}

const owns = (table: typeof threads | typeof topics, actor: BranchOwner) =>
  actor.workspaceId
    ? eq(table.workspaceId, actor.workspaceId)
    : and(eq(table.userId, actor.userId), isNull(table.workspaceId));

/** Use the actual thread PK. An unlinked, missing or foreign thread must
 * never fall back to the main topic. The caller owns the transaction. */
export async function branchHead(
  db: LobeChatDatabase,
  owner: BranchOwner,
  topicId: string,
  threadId?: string | null,
  lock = false,
) {
  const table = threadId ? threads : topics;
  const where = threadId
    ? and(eq(threads.id, threadId), eq(threads.topicId, topicId), owns(threads, owner))
    : and(eq(topics.id, topicId), owns(topics, owner));
  const query = db
    .select({ head: sql<BranchHead | null>`${table.metadata}->'loopBranch'` })
    .from(table)
    .where(where);
  // A concurrent insert into the topic must not wait for this lock.
  const [row] = await (lock ? query.for('no key update') : query);
  if (!row) return;
  if (!row.head) return null;
  const { id, generation, historyRev } = row.head;
  if (
    !id ||
    !Number.isSafeInteger(generation) ||
    !Number.isSafeInteger(historyRev) ||
    generation < 0 ||
    historyRev < 0
  )
    throw new Error('Invalid branch head');
  return row.head;
}

export const initialBranch = (): BranchHead => ({
  id: randomUUID(),
  generation: 0,
  historyRev: 0,
  activeTurnId: null,
  tailMessageId: null,
});

/** Changes only the private branch snapshot. Compare the actual stored
 * version even when the caller previously read without a lock. */
export async function writeBranch(
  db: LobeChatDatabase,
  owner: BranchOwner,
  topicId: string,
  threadId: string | null | undefined,
  expected: BranchHead | null,
  next: BranchHead,
) {
  const table = threadId ? threads : topics;
  const input = sql`coalesce(nullif(${table.metadata},'null'::jsonb),'{}'::jsonb)`;
  const matches = expected
    ? sql`${table.metadata}->'loopBranch'=${JSON.stringify(expected)}::jsonb`
    : sql`not jsonb_exists(${input},'loopBranch')`;
  const set = { metadata: sql`jsonb_set(${input},'{loopBranch}',${JSON.stringify(next)}::jsonb)` };
  const [changed] = threadId
    ? await db
        .update(threads)
        .set(set)
        .where(
          and(
            eq(threads.id, threadId),
            eq(threads.topicId, topicId),
            owns(threads, owner),
            matches,
          ),
        )
        .returning({ id: threads.id })
    : await db
        .update(topics)
        .set(set)
        .where(and(eq(topics.id, topicId), owns(topics, owner), matches))
        .returning({ id: topics.id });
  return !!changed;
}
