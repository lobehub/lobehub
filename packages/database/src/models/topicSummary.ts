import type { ChatTopicMetadata } from '@lobechat/types';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  not,
  notExists,
  notInArray,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';

import { messages, topics, userSettings } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { HIDDEN_SYSTEM_TOPIC_TRIGGERS } from '../utils/searchableMessage';
import { notShareVisitorTopic } from '../utils/shareVisitor';
import { notTrashed } from '../utils/softDelete';
import { CHANNEL_TOPIC_TRIGGER } from '../utils/topicVisibility';

export interface TopicSummaryCandidateCursor {
  id: string;
  imported?: boolean;
  /** Database precision, see `TopicSummarySnapshot`. */
  lastMessageUpdatedAt: string;
}

export interface ListTopicSummaryCandidatesOptions {
  cursor?: TopicSummaryCandidateCursor;
  force?: boolean;
  idleBefore: Date;
  limit: number;
  topicCreatedAfter: Date;
}

export interface TopicSummaryCandidate {
  id: string;
  /** Brought in from a local CLI transcript; listed after every other topic. */
  imported: boolean;
  /** Database precision, see `TopicSummarySnapshot`. */
  lastMessageUpdatedAt: string;
  userId: string;
  workspaceId: string | null;
}

/** The newest eligible message a summary or an analysis was made from. */
export interface TopicSummarySnapshot {
  lastMessageId: string;
  /**
   * From `messageUpdatedAtIso`, never from a `Date`: Postgres keeps microseconds and a `Date` drops
   * them, so the message would no longer equal its own timestamp and would count as newer than itself.
   */
  lastMessageUpdatedAt: string;
  topicId: string;
}

const toIso = (value: SQLWrapper) =>
  sql<string>`to_char(${value} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** `messages.updated_at` with every digit Postgres stores. */
export const messageUpdatedAtIso = toIso(messages.updatedAt);

export const toTimestamptz = (iso: string) => sql<Date>`${iso}::timestamptz`;

// Mirrors `DEFAULT_TOPIC_AUTO_SUMMARY_SYSTEM_AGENT_ITEM.enabled`: users who have
// never touched the setting are opted in; only an explicit `enabled: false` opts out.
const isTopicAutoSummaryEnabled = sql<boolean>`COALESCE((${userSettings.systemAgent}->'topicAutoSummary'->>'enabled')::boolean, true) = true`;
const SYSTEM_TOPIC_TRIGGERS = [
  // Background topics nobody reads or searches: a summary of them is money spent for no reader, and
  // the nightly batch of them would take run slots from real conversations.
  ...HIDDEN_SYSTEM_TOPIC_TRIGGERS,
  CHANNEL_TOPIC_TRIGGER,
  'cron',
  'eval',
  'task_manager',
  'task',
  'document',
];

export const topicSummaryEligibleMessage = and(
  isNotNull(messages.content),
  ne(messages.content, ''),
  inArray(messages.role, ['assistant', 'user']),
  // Main conversation only: a chatty sub-agent thread would push it out of the bounded transcript.
  isNull(messages.threadId),
  // A message sitting in the recycle bin must neither feed nor date the summary.
  notTrashed(messages.isDeleted),
);

const getAutoSummaryWatermark = () =>
  sql<Date>`COALESCE(NULLIF(COALESCE(${topics.metadata}->'autoSummary'->>'lastMessageUpdatedAt', ''), '')::timestamptz, 'epoch'::timestamptz)`.mapWith(
    topics.updatedAt,
  );

/** The topic failed on exactly these messages and its next attempt is not due. */
const isWaitingForRetry = (lastMessageUpdatedAt: SQLWrapper) => {
  // The clock of the caller, which also set `nextAttemptAt`, not the one of Postgres.
  const now = toTimestamptz(new Date().toISOString());
  const retry = sql`${topics.metadata}->'autoSummary'->'retry'`;
  return sql<boolean>`COALESCE((${retry}->>'lastMessageUpdatedAt')::timestamptz = ${lastMessageUpdatedAt} AND (${retry}->>'nextAttemptAt')::timestamptz > ${now}, false)`;
};

// Sorts last in the candidate list. Imported messages keep their old dates, so by date alone one
// import of hundreds would go before everybody's conversations and use up the run.
const isImportedTopic = sql<boolean>`COALESCE(jsonb_exists(${topics.metadata}, 'importedFrom'), false)`;

const mergeAutoSummaryMetadata = (marker: NonNullable<ChatTopicMetadata['autoSummary']>) =>
  sql`COALESCE(${topics.metadata}, '{}'::jsonb) || ${JSON.stringify({ autoSummary: marker })}::jsonb`;

/** Newest first, with the tie-break the fence below uses, so both agree on the latest message. */
export const newestMessageFirst = [desc(messages.updatedAt), desc(messages.id)];

/** An eligible message that arrived after the snapshot. */
const newerEligibleMessage = (db: LobeChatDatabase, snapshot: TopicSummarySnapshot) => {
  const snapshotAt = toTimestamptz(snapshot.lastMessageUpdatedAt);
  return db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, snapshot.topicId),
        topicSummaryEligibleMessage,
        or(
          gt(messages.updatedAt, snapshotAt),
          and(eq(messages.updatedAt, snapshotAt), gt(messages.id, snapshot.lastMessageId)),
        ),
      ),
    );
};

/** Write fence: the snapshot message is unchanged and still the newest eligible one. */
export const isTopicSnapshotCurrent = (db: LobeChatDatabase, snapshot: TopicSummarySnapshot) =>
  and(
    exists(
      db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.topicId, snapshot.topicId),
            topicSummaryEligibleMessage,
            eq(messages.id, snapshot.lastMessageId),
            eq(messages.updatedAt, toTimestamptz(snapshot.lastMessageUpdatedAt)),
          ),
        ),
    ),
    notExists(newerEligibleMessage(db, snapshot)),
  );

/**
 * The topic already has a summary of exactly these messages. A settled failure stores the same
 * watermark, but there a summary that arrives late is worth keeping.
 */
const isAlreadySummarized = (snapshot: TopicSummarySnapshot) => {
  const marker = sql`${topics.metadata}->'autoSummary'`;
  return sql<boolean>`(COALESCE(${marker}->>'lastMessageId', '') = ${snapshot.lastMessageId} AND COALESCE(${marker}->>'lastMessageUpdatedAt', '') = ${snapshot.lastMessageUpdatedAt} AND COALESCE(${marker}->>'failureReason', '') = '')`;
};

/** System-scoped queries used only by the authenticated background summary workflow. */
export class TopicSummaryModel {
  constructor(private readonly db: LobeChatDatabase) {}

  listCandidates = async ({
    cursor,
    force = false,
    idleBefore,
    limit,
    topicCreatedAfter,
  }: ListTopicSummaryCandidatesOptions): Promise<TopicSummaryCandidate[]> => {
    const lastMessageUpdatedAt = max(messages.updatedAt).mapWith(messages.updatedAt);
    const cursorAt = cursor && toTimestamptz(cursor.lastMessageUpdatedAt);
    const cursorImported = cursor?.imported ?? false;
    const cursorCondition = cursor
      ? or(
          gt(isImportedTopic, cursorImported),
          and(
            eq(isImportedTopic, cursorImported),
            or(
              gt(lastMessageUpdatedAt, cursorAt),
              and(eq(lastMessageUpdatedAt, cursorAt), gt(topics.id, cursor.id)),
            ),
          ),
        )
      : undefined;

    return this.db
      .select({
        id: topics.id,
        imported: isImportedTopic,
        lastMessageUpdatedAt: toIso(lastMessageUpdatedAt),
        userId: topics.userId,
        workspaceId: topics.workspaceId,
      })
      .from(topics)
      .innerJoin(messages, eq(messages.topicId, topics.id))
      .leftJoin(userSettings, eq(userSettings.id, topics.userId))
      .where(
        and(
          gte(topics.createdAt, topicCreatedAfter),
          // System-scoped read — no `buildWorkspaceWhere` funnel here, so the
          // recycle-bin gate is spelled out: never spend an LLM call on a
          // trashed topic.
          notTrashed(topics.isDeleted),
          topicSummaryEligibleMessage,
          or(isNull(topics.trigger), not(inArray(topics.trigger, SYSTEM_TOPIC_TRIGGERS))),
          or(isNull(topics.status), notInArray(topics.status, ['running', 'scheduled'])),
          // Visitor topics are creator-billed only through the share spend
          // gate; the auto-summary worker must never pick them, or a shared
          // agent's visitor turn would silently spend the creator's balance
          // outside the gate. See `notShareVisitorTopic` for the invariant.
          notShareVisitorTopic(),
          force ? undefined : isTopicAutoSummaryEnabled,
        ),
      )
      .groupBy(topics.id, topics.userId, topics.workspaceId, topics.metadata)
      .having(
        and(
          lte(lastMessageUpdatedAt, idleBefore),
          force ? undefined : ne(getAutoSummaryWatermark(), lastMessageUpdatedAt),
          force ? undefined : not(isWaitingForRetry(lastMessageUpdatedAt)),
          cursorCondition,
        ),
      )
      .orderBy(asc(isImportedTopic), asc(lastMessageUpdatedAt), asc(topics.id))
      .limit(limit);
  };

  /** `force` replaces a summary of the same messages; otherwise the first one written stays. */
  updateSummaryIfCurrent = async (
    input: TopicSummarySnapshot & { description: string; force?: boolean; summary: string },
  ): Promise<boolean> => {
    const marker: NonNullable<ChatTopicMetadata['autoSummary']> = {
      lastMessageId: input.lastMessageId,
      lastMessageUpdatedAt: input.lastMessageUpdatedAt,
      summarizedAt: new Date().toISOString(),
      version: 1,
    };

    const rows = await this.db
      .update(topics)
      .set({
        description: input.description,
        historySummary: input.summary,
        metadata: mergeAutoSummaryMetadata(marker),
        // Background bookkeeping must not move the conversation to the top of the user's list.
        updatedAt: sql`${topics.updatedAt}`,
      })
      .where(
        and(
          eq(topics.id, input.topicId),
          // Defense in depth against a visitor topic slipping past the
          // listCandidates filter and the service-layer guard (see
          // `notShareVisitorTopic`): the write fence itself refuses to touch
          // a share-visitor topic keyed only by id.
          notShareVisitorTopic(),
          // Trashed between candidate selection and commit → leave it alone.
          notTrashed(topics.isDeleted),
          isTopicSnapshotCurrent(this.db, input),
          input.force ? undefined : not(isAlreadySummarized(input)),
        ),
      )
      .returning({ id: topics.id });

    return rows.length > 0;
  };

  /**
   * Advance the watermark without a summary when another attempt is pointless
   * (only the user can fix the cause, or the retries ran out), so the dispatch
   * stops re-queueing the topic every run until a new message arrives. A summary
   * written earlier is kept.
   */
  markSummaryFailed = (
    input: TopicSummarySnapshot & { attemptCount?: number; reason: string },
  ): Promise<boolean> =>
    this.mergeFailureMarker(input, {
      // `undefined` would leave the count of an earlier failure in place.
      attemptCount: input.attemptCount ?? null,
      failedAt: new Date().toISOString(),
      failureReason: input.reason,
      lastMessageId: input.lastMessageId,
      lastMessageUpdatedAt: input.lastMessageUpdatedAt,
      retry: null,
      version: 1,
    });

  /**
   * Record a temporary failure. The watermark stays, so the topic is still a
   * candidate, but not before `nextAttemptAt`.
   */
  markSummaryRetry = (
    input: TopicSummarySnapshot & { attemptCount: number; nextAttemptAt: Date; reason: string },
  ): Promise<boolean> =>
    this.mergeFailureMarker(input, {
      retry: {
        attemptCount: input.attemptCount,
        failedAt: new Date().toISOString(),
        failureReason: input.reason,
        lastMessageUpdatedAt: input.lastMessageUpdatedAt,
        nextAttemptAt: input.nextAttemptAt.toISOString(),
      },
      version: 1,
    });

  /** `null` removes a field. */
  private mergeFailureMarker = async (
    input: TopicSummarySnapshot,
    marker: {
      [K in keyof NonNullable<ChatTopicMetadata['autoSummary']>]:
        NonNullable<ChatTopicMetadata['autoSummary']>[K] | null;
    },
  ): Promise<boolean> => {
    const rows = await this.db
      .update(topics)
      .set({
        // Merge into the existing marker: `summarizedAt` from an earlier summary survives.
        metadata: sql`jsonb_set(COALESCE(${topics.metadata}, '{}'::jsonb), '{autoSummary}', jsonb_strip_nulls(COALESCE(${topics.metadata}->'autoSummary', '{}'::jsonb) || ${JSON.stringify(marker)}::jsonb))`,
        updatedAt: sql`${topics.updatedAt}`,
      })
      .where(
        and(
          eq(topics.id, input.topicId),
          notShareVisitorTopic(),
          notTrashed(topics.isDeleted),
          // A newer message means a later run owns the watermark; never rewind it.
          notExists(newerEligibleMessage(this.db, input)),
        ),
      )
      .returning({ id: topics.id });

    return rows.length > 0;
  };
}
