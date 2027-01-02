import type { AgentHarness, HarnessChange, TopicHarnessChange } from '@lobechat/types';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';

import { agentOperations, messages, threads, topics } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import type { TopicModelContext } from './context';
import { topicWriteTime } from './writeTime';

const ENDED = ['abandoned', 'done', 'error', 'interrupted'] as const;

/** Merges fields into the metadata, which may be missing. */
const withFields = (fields: Record<string, unknown>) =>
  sql`coalesce(nullif(${topics.metadata}, 'null'::jsonb), '{}'::jsonb) || ${JSON.stringify(fields)}::jsonb`;

/**
 * Record that somebody chose the engine of a topic. It counts from the next round on, and only
 * that round changes `harness`. Returns nothing for a group, which the Go engine cannot run.
 */
export const switchHarness = async (
  ctx: TopicModelContext,
  id: string,
  to: AgentHarness,
  change: HarnessChange,
) =>
  ctx.db
    .update(topics)
    .set({
      metadata: withFields({ harnessUpgrade: { ...change, to } }),
      updatedAt: topicWriteTime(),
    })
    .where(
      and(eq(topics.id, id), ctx.ownership(), to === 'go-v1' ? isNull(topics.groupId) : undefined),
    )
    .returning();

/** The engine a round was given, and the change of the agent that brought it, if one did. */
export interface RoundHarness {
  change?: TopicHarnessChange;
  harness: AgentHarness;
}

/**
 * Record the engine a topic was given as a round begins. A topic that had it stays as it is, and so
 * does one that somebody switched since the share of the rollout was found to bring it.
 */
export const recordHarness = async (
  ctx: TopicModelContext,
  id: string,
  { change, harness }: RoundHarness,
) => {
  await ctx.db
    .update(topics)
    .set({
      metadata: withFields({ harness, ...(change && { harnessUpgrade: change }) }),
      updatedAt: topicWriteTime(),
    })
    .where(
      and(
        eq(topics.id, id),
        ctx.ownership(),
        sql`coalesce(${topics.metadata}->>'harness', 'legacy') <> ${harness}`,
        change?.source === 'rollout'
          ? sql`not coalesce(jsonb_exists(${topics.metadata}, 'harnessUpgrade'), false)`
          : undefined,
      ),
    );
};

const hasBranch = (table: typeof threads | typeof topics) =>
  sql`coalesce(jsonb_exists(${table.metadata}, 'turnBranch'), false)`;

/** The Go turn a branch belongs to has ended, or there is none. */
const isIdle = (table: typeof threads | typeof topics, db: LobeChatDatabase) =>
  sql`not exists (${db
    .select({ one: sql`1` })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, sql`${table.metadata} #>> '{turnBranch,activeTurnId}'`),
        notInArray(agentOperations.status, [...ENDED]),
      ),
    )})`;

/**
 * A round of the previous engine begins here: forget what only the Go engine keeps about the topic
 * and its threads, so that it starts from the stored messages again once it is back. A branch a Go
 * turn still holds stays until that turn ends.
 *
 * Whether there is a branch also says which engine ran the last round. `harness` does not: it is
 * the engine that was chosen, also while the emergency switch keeps rounds off it.
 *
 * Returns what a Go turn still holds: the ids of threads, and null for the topic itself.
 */
export const leaveGo = async (
  ctx: TopicModelContext,
  id: string,
  round?: RoundHarness,
): Promise<(string | null)[]> =>
  ctx.db.transaction(async (tx) => {
    const db = tx as unknown as LobeChatDatabase;
    // Topic, thread: the order every writer locks them in.
    const [topic] = await tx
      .select({ id: topics.id })
      .from(topics)
      .where(and(eq(topics.id, id), ctx.ownership()))
      .for('update');
    if (!topic) return [];
    if (round) await recordHarness({ ...ctx, db }, id, round);
    await tx
      .update(topics)
      .set({ metadata: sql`${topics.metadata} - 'turnBranch'`, updatedAt: topicWriteTime() })
      .where(and(eq(topics.id, id), hasBranch(topics), isIdle(topics, db)));
    await tx
      .update(threads)
      .set({ metadata: sql`${threads.metadata} - 'turnBranch'` })
      .where(and(eq(threads.topicId, id), hasBranch(threads), isIdle(threads, db)));

    const [heldTopic, heldThreads] = [
      await tx
        .select({ id: topics.id })
        .from(topics)
        .where(and(eq(topics.id, id), hasBranch(topics))),
      await tx
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.topicId, id), hasBranch(threads))),
    ];
    return [...heldTopic.map(() => null), ...heldThreads.map((thread) => thread.id)];
  });

/**
 * Give a topic that was bound when it was created, and in which nothing has been said yet,
 * back to the previous engine. Returns nothing when the topic is in use. One that a share of the
 * rollout brought is undecided again.
 */
export const releaseUnusedHarness = async (ctx: TopicModelContext, id: string) =>
  ctx.db
    .update(topics)
    .set({
      metadata: sql`${topics.metadata} - array['harness', 'harnessUpgrade']`,
      updatedAt: topicWriteTime(),
    })
    .where(
      and(
        eq(topics.id, id),
        ctx.ownership(),
        sql`coalesce(${topics.metadata}->>'harness', '') = 'go-v1'`,
        sql`not coalesce(jsonb_exists(${topics.metadata}, 'turnBranch'), false)`,
        sql`coalesce(${topics.metadata}->'harnessUpgrade'->>'source', 'rollout') = 'rollout'`,
        sql`coalesce(${topics.metadata}->'runningOperation'->>'operationId', '') = ''`,
        sql`not exists (select 1 from ${messages} where ${messages.topicId} = ${topics.id})`,
      ),
    )
    .returning();
