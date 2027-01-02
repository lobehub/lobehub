import { randomUUID } from 'node:crypto';

import { isGoOperation } from '@lobechat/const/operationId';
import type { ChatTopicMetadata } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { threads, topics } from '../schemas/topic';
import type { LobeChatDatabase } from '../type';
import { lacksGo } from './agentEngine';
import { storedObject } from './jsonObject';

export type BranchOwner = { userId: string; workspaceId?: string | null };
export type BranchHead = {
  id: string;
  activeTurnId: string | null;
  generation: number;
  historyRev: number;
  tailMessageId: string | null;
};

/**
 * Whether the Go engine may have written in a topic, whichever has it now. Its messages name their
 * turns and approvals, which a copy must not reach. Any change of the engine says so, because every
 * topic without one is either on the previous engine since it exists or still on this one.
 */
export const hasGoHistory = (metadata?: ChatTopicMetadata | null) =>
  metadata?.harness === 'go-v1' || !!metadata?.harnessUpgrade;

/** Whether the Go engine ran the last round here: a round of the previous one drops the branch. */
export const hasTurnBranch = (metadata?: object | null) =>
  !!(metadata as { turnBranch?: unknown } | null | undefined)?.turnBranch;

/** `hasGoHistory` for a row of `topics`. Never NULL. */
export const hadGo = sql<boolean>`coalesce(${topics.metadata}->>'harness' = 'go-v1'
  or jsonb_exists(${topics.metadata}, 'harnessUpgrade'), false)`;

/** What a copy of a topic keeps, which starts as a conversation of its own. */
export const copiedTopicMetadata = (metadata?: ChatTopicMetadata | null) =>
  lacksGo() && metadata?.harness === 'go-v1' ? withoutEngine(metadata) : metadata;

export function withoutBranch<T>(value: T): T {
  if (!value || typeof value !== 'object' || !('turnBranch' in value)) return value;
  const clean = { ...value };
  delete (clean as Record<string, unknown>).turnBranch;
  return clean;
}

/** The metadata of a topic without its binding to the Go engine, for a copy that is not bound. */
export function withoutEngine(metadata?: ChatTopicMetadata | null): ChatTopicMetadata {
  const { harness: _harness, harnessUpgrade: _upgrade, ...rest } = withoutBranch(metadata) ?? {};
  // An imported topic is not checked, so the field may miss.
  if (isGoOperation(rest.runningOperation?.operationId)) delete rest.runningOperation;
  return rest;
}

export function keepThreadBranch(value: unknown) {
  const plain = withoutBranch(value);
  return sql`case when coalesce(jsonb_exists(${threads.metadata}, 'turnBranch'), false)
    then ${JSON.stringify(plain ?? {})}::jsonb || jsonb_build_object('turnBranch', ${threads.metadata}->'turnBranch')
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
    .select({ head: sql<BranchHead | null>`${table.metadata}->'turnBranch'` })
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
  const input = storedObject(table.metadata);
  const matches = expected
    ? sql`${table.metadata}->'turnBranch'=${JSON.stringify(expected)}::jsonb`
    : sql`not jsonb_exists(${input},'turnBranch')`;
  const set = { metadata: sql`jsonb_set(${input},'{turnBranch}',${JSON.stringify(next)}::jsonb)` };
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
