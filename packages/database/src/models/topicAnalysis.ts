import type {
  TopicAnalysisResult,
  TopicAnalysisReview,
  TopicAnalysisReviewSource,
} from '@lobechat/types';
import {
  and,
  count,
  desc,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from 'drizzle-orm';

import { messages, topicAnalyses, type TopicAnalysisItem, topics } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { notTrashed } from '../utils/softDelete';
import { topicSummaryEligibleMessage } from './topicSummary';

/** The topic's own consumption at analysis time; `null` means not measured. */
export interface TopicUsageSnapshot {
  assistantMessages: number;
  llmCalls: number | null;
  toolCalls: number;
  topicModel: string | null;
  topicProvider: string | null;
  totalCost: number | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalTokens: number | null;
  userMessages: number;
}

export interface SaveTopicAnalysisParams {
  lastMessageId: string;
  lastMessageUpdatedAt: Date;
  result: TopicAnalysisResult;
  topicId: string;
  usage?: TopicUsageSnapshot;
}

export interface SetTopicAnalysisReviewParams {
  /** `null` removes this source's review. */
  review: TopicAnalysisReview | null;
  source: TopicAnalysisReviewSource;
  taxonomyVersion: string;
  topicId: string;
}

export interface ListReviewedTopicAnalysesParams {
  /** From `nextCursor` of the previous page. */
  cursor?: string;
  limit: number;
  /** Only analyses this source reviewed, ordered by its review time. */
  source?: TopicAnalysisReviewSource;
  taxonomyVersion: string;
}

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** Position after a row in newest-review-first order, as an opaque string. */
export const encodeReviewedTopicAnalysisCursor = (reviewedAt: string, id: string) =>
  `${reviewedAt}_${id}`;

/** Returns `null` for a cursor `listReviewed` did not produce. */
export const decodeReviewedTopicAnalysisCursor = (
  cursor: string,
): { id: string; reviewedAt: string } | null => {
  const [reviewedAt, id, ...rest] = cursor.split('_');
  if (!reviewedAt || !id || rest.length > 0 || !UUID_PATTERN.test(id)) return null;
  if (Number.isNaN(new Date(reviewedAt).getTime())) return null;

  return { id, reviewedAt };
};

/** Topic classifications owned by one user, scoped to a workspace when given. */
export class TopicAnalysisModel {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * Insert the analysis, or replace the existing one for the same topic and
   * taxonomy version. Either write is accepted only while the analyzed snapshot
   * is still the topic's newest eligible message (the same fence the summary
   * write uses): an analysis whose messages were edited, removed or overtaken
   * while it ran is rejected, while a fresh analysis after the newest message was
   * deleted is not. Returns `undefined` when rejected.
   */
  save = async ({
    lastMessageId,
    lastMessageUpdatedAt,
    result,
    topicId,
    usage,
  }: SaveTopicAnalysisParams) => {
    const isCurrent = this.isSnapshotCurrent(topicId, lastMessageId, lastMessageUpdatedAt);

    // The insert branch has no WHERE of its own, so check the fence up front;
    // the conflict branch re-checks it atomically inside the same statement.
    const [current] = await this.db
      .select({ ok: sql<number>`1` })
      .from(topics)
      .where(and(eq(topics.id, topicId), isCurrent));
    if (!current) return;

    const values = {
      ...usage,
      category: result.category,
      intent: result.intent ?? null,
      labels: result.labels ?? null,
      lastMessageId,
      metadata: result.metadata ?? null,
      lastMessageUpdatedAt,
      model: result.model,
      outcome: result.outcome ?? null,
      provider: result.provider,
      secondaryCategory: result.secondaryCategory ?? null,
    };

    const [row] = await this.db
      .insert(topicAnalyses)
      .values({
        ...values,
        taxonomyVersion: result.taxonomyVersion,
        topicId,
        userId: this.userId,
        workspaceId: this.workspaceId ?? null,
      })
      .onConflictDoUpdate({
        // `review` is left out on purpose: reviews survive re-analysis, since each one
        // carries the model values it judged. Only `setReview` writes that column.
        set: { ...values, updatedAt: new Date() },
        setWhere: isCurrent,
        target: [topicAnalyses.topicId, topicAnalyses.taxonomyVersion],
      })
      .returning();

    return row;
  };

  /** The snapshot message is unchanged and no newer eligible message exists. */
  private isSnapshotCurrent = (
    topicId: string,
    lastMessageId: string,
    lastMessageUpdatedAt: Date,
  ) =>
    and(
      exists(
        this.db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.topicId, topicId),
              topicSummaryEligibleMessage,
              eq(messages.id, lastMessageId),
              eq(messages.updatedAt, lastMessageUpdatedAt),
            ),
          ),
      ),
      notExists(
        this.db
          .select({ id: messages.id })
          .from(messages)
          .where(
            and(
              eq(messages.topicId, topicId),
              topicSummaryEligibleMessage,
              or(
                gt(messages.updatedAt, lastMessageUpdatedAt),
                and(eq(messages.updatedAt, lastMessageUpdatedAt), gt(messages.id, lastMessageId)),
              ),
            ),
          ),
      ),
    );

  /**
   * Read the topic's rolled-up token and cost totals plus live message counts.
   * The topic is not re-checked for ownership: callers pass a topic they already
   * resolved for this user.
   */
  snapshotTopicUsage = async (topicId: string): Promise<TopicUsageSnapshot | undefined> => {
    const [topic] = await this.db
      .select({
        llmCalls: sql<number | null>`NULLIF(${topics.usage}->'llm'->>'apiCalls', '')::int`,
        topicModel: topics.model,
        topicProvider: topics.provider,
        totalCost: topics.totalCost,
        totalInputTokens: topics.totalInputTokens,
        totalOutputTokens: topics.totalOutputTokens,
        totalTokens: topics.totalTokens,
      })
      .from(topics)
      .where(eq(topics.id, topicId))
      .limit(1);
    if (!topic) return;

    const roleCounts = await this.db
      .select({ count: count(), role: messages.role })
      .from(messages)
      .where(and(eq(messages.topicId, topicId), notTrashed(messages.isDeleted)))
      .groupBy(messages.role);
    const countOf = (role: string) => roleCounts.find((row) => row.role === role)?.count ?? 0;

    return {
      ...topic,
      assistantMessages: countOf('assistant'),
      llmCalls: topic.llmCalls === null ? null : Number(topic.llmCalls),
      toolCalls: countOf('tool'),
      userMessages: countOf('user'),
    };
  };

  findByTopic = async (
    topicId: string,
    taxonomyVersion: string,
  ): Promise<TopicAnalysisItem | undefined> => {
    const [row] = await this.db
      .select()
      .from(topicAnalyses)
      .where(
        and(
          eq(topicAnalyses.topicId, topicId),
          eq(topicAnalyses.taxonomyVersion, taxonomyVersion),
          eq(topicAnalyses.userId, this.userId),
          this.workspaceId
            ? eq(topicAnalyses.workspaceId, this.workspaceId)
            : isNull(topicAnalyses.workspaceId),
        ),
      )
      .limit(1);

    return row;
  };

  // --------------- System-wide static methods ---------------
  // Calibration reads and writes analyses across every user's topics. Authorization is
  // the caller's job (an admin-only endpoint); never use these as an ownership check.

  /** The analysis of a topic under a taxonomy version, whoever owns the topic. */
  static findByTopicVersion = async (
    db: LobeChatDatabase,
    topicId: string,
    taxonomyVersion: string,
  ): Promise<TopicAnalysisItem | undefined> => {
    const [row] = await db
      .select()
      .from(topicAnalyses)
      .where(
        and(eq(topicAnalyses.topicId, topicId), eq(topicAnalyses.taxonomyVersion, taxonomyVersion)),
      )
      .limit(1);

    return row;
  };

  /**
   * Write or remove one source's review in a single statement, leaving the other
   * source's review and the analysis itself untouched. `updated_at` keeps marking
   * when the analysis was written, not when it was reviewed. Removing the last
   * review sets the column back to NULL. Returns `null` when the topic has no
   * analysis under that taxonomy version.
   */
  static setReview = async (
    db: LobeChatDatabase,
    { review, source, taxonomyVersion, topicId }: SetTopicAnalysisReviewParams,
  ): Promise<TopicAnalysisItem | null> => {
    const next = review
      ? sql`coalesce(${topicAnalyses.review}, '{}'::jsonb) || jsonb_build_object(${source}::text, ${JSON.stringify(review)}::jsonb)`
      : sql`nullif(${topicAnalyses.review} - ${source}::text, '{}'::jsonb)`;

    const [row] = await db
      .update(topicAnalyses)
      .set({ review: next, updatedAt: sql`${topicAnalyses.updatedAt}` })
      .where(
        and(eq(topicAnalyses.topicId, topicId), eq(topicAnalyses.taxonomyVersion, taxonomyVersion)),
      )
      .returning();

    return row ?? null;
  };

  /**
   * One taxonomy version's reviewed analyses, newest review first: by the given
   * source's review time, or by the later of both sources' when no source is given.
   */
  static listReviewed = async (
    db: LobeChatDatabase,
    { cursor, limit, source, taxonomyVersion }: ListReviewedTopicAnalysesParams,
  ): Promise<{ items: TopicAnalysisItem[]; nextCursor: string | null }> => {
    const after = cursor ? decodeReviewedTopicAnalysisCursor(cursor) : null;
    if (cursor && !after) throw new TypeError(`Invalid reviewed topic analysis cursor: ${cursor}`);

    // `reviewedAt` is an ISO 8601 UTC string, which sorts as text in time order.
    const reviewedAtOf = (key: TopicAnalysisReviewSource) =>
      sql`${topicAnalyses.review} -> ${key}::text ->> 'reviewedAt'`;
    const reviewedAt = source
      ? reviewedAtOf(source)
      : sql`greatest(${reviewedAtOf('human')}, ${reviewedAtOf('judge')})`;

    const rows = await db
      .select({ reviewedAt: sql<string>`${reviewedAt}`, row: topicAnalyses })
      .from(topicAnalyses)
      .where(
        and(
          eq(topicAnalyses.taxonomyVersion, taxonomyVersion),
          source
            ? // Key existence, not `-> key IS NOT NULL`: see jsonbNullTest.test.ts.
              sql`coalesce(jsonb_exists(${topicAnalyses.review}, ${source}::text), false)`
            : isNotNull(topicAnalyses.review),
          after
            ? or(
                lt(reviewedAt, after.reviewedAt),
                and(eq(reviewedAt, after.reviewedAt), lt(topicAnalyses.id, after.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(reviewedAt), desc(topicAnalyses.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const last = page.at(-1);

    return {
      items: page.map(({ row }) => row),
      nextCursor:
        rows.length > limit && last
          ? encodeReviewedTopicAnalysisCursor(last.reviewedAt, last.row.id)
          : null,
    };
  };
}
