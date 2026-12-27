import type { ChatTopicMetadata, TopicUserMemoryExtractRunState } from '@lobechat/types';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  max,
  ne,
  or,
  sql,
} from 'drizzle-orm';

import { messages, topics } from '../../schemas';
import { notEvalTopic } from '../../utils/evalTopic';
import { notChannelTopic } from '../../utils/topicVisibility';
import type { TopicModelContext } from './context';
import type { ListTopicsForMemoryExtractorCursor } from './types';

export const listTopicsForMemoryExtractor = async (
  ctx: TopicModelContext,
  options: {
    cursor?: ListTopicsForMemoryExtractorCursor;
    endDate?: Date;
    ignoreExtracted?: boolean;
    limit?: number;
    startDate?: Date;
  } = {},
) => {
  const cursorCondition = options.cursor
    ? and(
        ne(topics.id, options.cursor.id),
        or(
          gt(topics.createdAt, options.cursor.createdAt),
          and(eq(topics.createdAt, options.cursor.createdAt), gt(topics.id, options.cursor.id)),
        ),
      )
    : undefined;

  return ctx.db.query.topics.findMany({
    columns: {
      createdAt: true,
      id: true,
      metadata: true,
      userId: true,
    },
    limit: options.limit,
    orderBy: (fields, { asc }) => [asc(fields.createdAt), asc(fields.id)],
    where: and(
      ctx.ownership(),
      // Share-visitor conversations are not the creator's own speech — never
      // feed them into the creator's memory extraction. Channel runs carry
      // other members' Channel content, which stays inside the Channel.
      ctx.notShareVisitor(),
      notChannelTopic(),
      // Eval dialogue is a test script, not the user's own speech.
      notEvalTopic(),
      options.startDate ? gte(topics.createdAt, options.startDate) : undefined,
      options.endDate ? lte(topics.createdAt, options.endDate) : undefined,
      options.ignoreExtracted
        ? undefined
        : // COALESCE, not `IS DISTINCT FROM`: a null test on a jsonb arrow
          // expression crashes the production engine (see the note on the class).
          // A null `metadata` extracts to '' here too, so this covers it.
          sql`COALESCE(${topics.metadata}->>'userMemoryExtractStatus', '') <> 'completed'`,
      cursorCondition,
    ),
  });
};

export const countTopicsForMemoryExtractor = async (
  ctx: TopicModelContext,
  options: {
    endDate?: Date;
    ignoreExtracted?: boolean;
    startDate?: Date;
  } = {},
) => {
  const result = await ctx.db
    .select({ total: count(topics.id) })
    .from(topics)
    .where(
      and(
        ctx.ownership(),
        ctx.notShareVisitor(),
        notChannelTopic(),
        notEvalTopic(),
        options.startDate ? gte(topics.createdAt, options.startDate) : undefined,
        options.endDate ? lte(topics.createdAt, options.endDate) : undefined,
        options.ignoreExtracted
          ? undefined
          : sql`COALESCE(${topics.metadata}->>'userMemoryExtractStatus', '') <> 'completed'`,
      ),
    );

  return result[0]?.total ?? 0;
};

/**
 * Resets the memory-extraction state of all the caller's topics back to
 * `pending`, clearing any previous run summary. Used by "purge all
 * memories": after memories are deleted, topics keep `userMemoryExtractStatus =
 * 'completed'`, so `isTopicExtracted()` skips them forever and nothing can
 * ever be re-extracted. Resetting to `pending` makes the next memory
 * analysis re-process them. Fixes #18498.
 *
 * Scoped by `userId` only (not `mine()`): `deleteAll` removes every memory
 * belonging to the caller regardless of workspace scope, so the reset must
 * cover topics across personal and all workspace scopes alike, otherwise
 * topics in the other scope keep `completed` and stay stuck behind the
 * extraction skip gate.
 */
export const resetMemoryExtractStatus = async (ctx: TopicModelContext) => {
  return ctx.db
    .update(topics)
    .set({
      // The covered-until mark stays, moved to now: automatic extraction must not bring back
      // what the user just deleted, while an analysis the user starts still reads everything.
      metadata: sql`COALESCE(${topics.metadata}, '{}'::jsonb) || ${JSON.stringify({
        userMemoryExtractRunState: { lastMessageAt: new Date().toISOString() },
        userMemoryExtractStatus: 'pending',
      })}::jsonb`,
      updatedAt: sql`${topics.updatedAt}`,
    })
    .where(eq(topics.userId, ctx.userId));
};

/**
 * Topic triggers whose user messages are typed by the account owner. An allowlist, so a new
 * automated trigger stays out until someone decides otherwise. Bot topics are left out because a
 * group chat stores every participant's messages under the owner.
 */
const AUTO_MEMORY_TRIGGERS = ['chat'];

/** The last message an extraction run covered; ISO strings, so they compare as text. */
const extractedUntil = sql<string>`COALESCE(${topics.metadata} #>> '{userMemoryExtractRunState,lastMessageAt}', '')`;

/**
 * Whether the topic changed after the last run listed it. A run keeps `updatedAt` as it was, so
 * this drops settled topics before their messages are read.
 */
const changedSinceLastRun = sql`to_char(${topics.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') > COALESCE(${topics.metadata} #>> '{userMemoryExtractRunState,lastRunAt}', '')`;

export interface AutoMemoryTopic {
  id: string;
  /** ISO time of the newest message, the value a run records as covered. */
  lastMessageAt: string;
}

/**
 * The caller's conversations that automatic extraction should read now: personal, typed by the
 * owner, long enough, quiet since `idleBefore`, and holding messages no earlier run covered.
 * Newest first, so today's conversations never wait behind the history backfill.
 */
export const listTopicsForAutoMemory = async (
  ctx: TopicModelContext,
  options: { activeAfter: Date; idleBefore: Date; limit: number; minUserMessages: number },
): Promise<AutoMemoryTopic[]> => {
  const lastMessageAt = max(messages.createdAt);

  const rows = await ctx.db
    .select({ extractedUntil, id: topics.id, lastMessageAt })
    .from(topics)
    .innerJoin(messages, and(eq(messages.topicId, topics.id), eq(messages.userId, topics.userId)))
    .where(
      and(
        ctx.ownership(),
        eq(topics.userId, ctx.userId),
        // Memory follows the person into every space, so a workspace conversation must not feed it.
        isNull(topics.workspaceId),
        or(isNull(topics.trigger), inArray(topics.trigger, AUTO_MEMORY_TRIGGERS)),
        gte(topics.updatedAt, options.activeAfter),
        changedSinceLastRun,
        isNull(messages.threadId),
      ),
    )
    .groupBy(topics.id)
    .having(
      and(
        gte(lastMessageAt, options.activeAfter),
        lte(lastMessageAt, options.idleBefore),
        sql`COUNT(*) FILTER (WHERE ${messages.role} = 'user') >= ${options.minUserMessages}`,
      ),
    )
    .orderBy(desc(lastMessageAt), asc(topics.id));

  return rows
    .map((row) => ({
      extractedUntil: row.extractedUntil,
      id: row.id,
      lastMessageAt: row.lastMessageAt!.toISOString(),
    }))
    .filter((row) => row.lastMessageAt > row.extractedUntil)
    .slice(0, options.limit)
    .map(({ id, lastMessageAt }) => ({ id, lastMessageAt }));
};

const setRunState = (
  runState: TopicUserMemoryExtractRunState,
  status: NonNullable<ChatTopicMetadata['userMemoryExtractStatus']>,
) => ({
  metadata: sql`COALESCE(${topics.metadata}, '{}'::jsonb) || ${JSON.stringify({
    userMemoryExtractRunState: runState,
    userMemoryExtractStatus: status,
  })}::jsonb`,
  // Background bookkeeping must not move the conversation to the top of the user's list.
  updatedAt: sql`${topics.updatedAt}`,
});

/**
 * Takes a topic for one extraction run. Runs of the same user can overlap when the queue is
 * behind; only the one that moves the covered-until mark forward reads the topic. Returns the
 * previous state so a failed run can put it back, or `null` when another run has it.
 */
export const claimAutoMemoryTopic = async (
  ctx: TopicModelContext,
  topic: AutoMemoryTopic,
  /** When the topic was listed: later changes to it still count as new for the next run. */
  listedAt: Date,
): Promise<{ previous: TopicUserMemoryExtractRunState } | null> =>
  ctx.db.transaction(async (tx) => {
    const scope = and(eq(topics.id, topic.id), eq(topics.userId, ctx.userId), ctx.ownership());
    const [row] = await tx
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(scope)
      .for('update');
    if (!row) return null;

    const previous = row.metadata?.userMemoryExtractRunState ?? {};
    if ((previous.lastMessageAt ?? '') >= topic.lastMessageAt) return null;

    await tx
      .update(topics)
      .set(
        setRunState(
          { ...previous, lastMessageAt: topic.lastMessageAt, lastRunAt: listedAt.toISOString() },
          'pending',
        ),
      )
      .where(scope);
    return { previous };
  });

/** Records how a claimed topic ended. */
export const settleAutoMemoryTopic = async (
  ctx: TopicModelContext,
  topicId: string,
  runState: TopicUserMemoryExtractRunState,
  status: 'completed' | 'failed' | 'pending',
) => {
  await ctx.db
    .update(topics)
    .set(setRunState(runState, status))
    .where(and(eq(topics.id, topicId), eq(topics.userId, ctx.userId)));
};

/** What both sides said on the main line of a conversation, oldest first. */
export const listAutoMemoryMessages = async (ctx: TopicModelContext, topicId: string) =>
  ctx.db
    .select({
      content: messages.content,
      createdAt: messages.createdAt,
      id: messages.id,
      role: messages.role,
    })
    .from(messages)
    .where(
      and(
        ctx.messageOwnership(),
        eq(messages.topicId, topicId),
        inArray(messages.role, ['user', 'assistant']),
        isNull(messages.threadId),
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));
