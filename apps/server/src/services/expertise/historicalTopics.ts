import { expertiseRuns, messages, topics } from '@lobechat/database/schemas';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  or,
  sql,
} from 'drizzle-orm';

import { ExpertiseModel } from '@/database/models/expertise';
import type { LobeChatDatabase } from '@/database/type';
import { notShareVisitorMessage, notShareVisitorTopic } from '@/database/utils/shareVisitor';
import { notTrashed } from '@/database/utils/softDelete';

export const MAX_HISTORICAL_TOPIC_SELECTION = 200;

export interface HistoricalTopicScope {
  userId: string;
  workspaceId?: string;
}

export interface HistoricalTopicCursor {
  lastActivityAt: Date;
  topicId: string;
}

export interface HistoricalTopicSummary {
  lastActivityAt: Date;
  messageCount: number;
  reviewed: boolean;
  title: string | null;
  topicId: string;
}

export interface HistoricalTopicSelectionOptions {
  limit?: number;
  topicIds?: string[];
}

const escapeLike = (value: string) => value.replaceAll(/[\\%_]/g, '\\$&');

const messageScopeWhere = (scope: HistoricalTopicScope) =>
  scope.workspaceId
    ? eq(messages.workspaceId, scope.workspaceId)
    : and(eq(messages.userId, scope.userId), isNull(messages.workspaceId));

/**
 * The topics an agent has ever spoken in, resolved through indexes rather than a scan.
 *
 * A message belongs to the agent when `messages.agentId` says so, or — for rows written
 * before messages carried an agent — when the topic itself is the agent's. The naive
 * `COALESCE(messages.agentId, topics.agentId) = ?` form expresses the same thing but forces
 * Postgres to walk every message the user owns; both arms here start from an agent index.
 */
export const historicalTopicCandidates = (
  db: LobeChatDatabase,
  scope: HistoricalTopicScope,
  agentId: string,
) => {
  const scopeWhere = messageScopeWhere(scope);

  // Share-visitor topics/messages are billed to the creator but are visitor traffic,
  // not the creator's own activity — they must never feed self-learning/expertise
  // ingestion. See `notShareVisitorMessage`/`notShareVisitorTopic` for the shared rule.
  const byMessageAgent = db
    .select({ topicId: messages.topicId })
    .from(messages)
    .innerJoin(topics, and(eq(topics.id, messages.topicId), notTrashed(topics.isDeleted)))
    .where(
      and(
        scopeWhere,
        eq(messages.agentId, agentId),
        isNotNull(messages.topicId),
        notTrashed(messages.isDeleted),
        notShareVisitorMessage(),
      ),
    );
  const byTopicAgent = db
    .select({ topicId: messages.topicId })
    .from(messages)
    .innerJoin(topics, eq(topics.id, messages.topicId))
    .where(
      and(
        scopeWhere,
        isNull(messages.agentId),
        eq(topics.agentId, agentId),
        notTrashed(messages.isDeleted),
        notTrashed(topics.isDeleted),
        notShareVisitorTopic(),
      ),
    );

  return byMessageAgent.union(byTopicAgent).as('historical_topic_candidates');
};

/** Counts historical topics so the UI can explain the scope before scheduling the backfill. */
export const countHistoricalTopics = async (
  db: LobeChatDatabase,
  scope: HistoricalTopicScope,
  agentId: string,
) => {
  const candidates = historicalTopicCandidates(db, scope, agentId);
  const [row] = await db.select({ count: count() }).from(candidates);

  return row?.count ?? 0;
};

/** Lists existing conversations owned by this agent in chronological order for full backfill. */
export const listHistoricalTopics = async (
  db: LobeChatDatabase,
  scope: HistoricalTopicScope,
  agentId: string,
  options: { cursor?: HistoricalTopicCursor; limit?: number } = {},
) => {
  const candidates = historicalTopicCandidates(db, scope, agentId);
  const scopeWhere = messageScopeWhere(scope);

  const lastActivity = max(messages.createdAt);
  return db
    .select({
      lastActivityAt: lastActivity,
      topicId: sql<string>`${messages.topicId}`,
    })
    .from(messages)
    .innerJoin(candidates, eq(candidates.topicId, messages.topicId))
    .where(and(scopeWhere, notTrashed(messages.isDeleted)))
    .groupBy(messages.topicId)
    .having(
      options.cursor
        ? or(
            gt(lastActivity, options.cursor.lastActivityAt),
            and(
              eq(lastActivity, options.cursor.lastActivityAt),
              gt(messages.topicId, options.cursor.topicId),
            ),
          )
        : undefined,
    )
    .limit(options.limit ?? 50)
    .orderBy(asc(lastActivity), asc(messages.topicId));
};

/**
 * Lists candidate topics newest-first for the warm-up picker, with optional title search
 * and whether every currently bound domain has already practiced on each topic.
 */
export const listHistoricalTopicSummaries = async (
  db: LobeChatDatabase,
  scope: HistoricalTopicScope,
  agentId: string,
  options: { cursor?: HistoricalTopicCursor; limit?: number; search?: string } = {},
): Promise<{
  items: HistoricalTopicSummary[];
  nextCursor?: { lastActivityAt: string; topicId: string };
}> => {
  const pageSize = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const candidates = historicalTopicCandidates(db, scope, agentId);
  const scopeWhere = messageScopeWhere(scope);
  const search = options.search?.trim();

  const lastActivity = max(messages.createdAt);
  const rows = await db
    .select({
      lastActivityAt: lastActivity,
      messageCount: sql<number>`count(*)::int`,
      title: topics.title,
      topicId: sql<string>`${messages.topicId}`,
    })
    .from(messages)
    .innerJoin(candidates, eq(candidates.topicId, messages.topicId))
    .innerJoin(topics, eq(topics.id, messages.topicId))
    .where(
      and(
        scopeWhere,
        notTrashed(messages.isDeleted),
        notShareVisitorMessage(),
        search ? ilike(topics.title, `%${escapeLike(search)}%`) : undefined,
      ),
    )
    .groupBy(messages.topicId, topics.title)
    .having(
      options.cursor
        ? or(
            lt(lastActivity, options.cursor.lastActivityAt),
            and(
              eq(lastActivity, options.cursor.lastActivityAt),
              lt(messages.topicId, options.cursor.topicId),
            ),
          )
        : undefined,
    )
    .limit(pageSize + 1)
    .orderBy(desc(lastActivity), desc(messages.topicId));

  const hasMore = rows.length > pageSize;
  const page = (hasMore ? rows.slice(0, pageSize) : rows).filter(
    (row): row is typeof row & { lastActivityAt: Date } => row.lastActivityAt instanceof Date,
  );
  if (page.length === 0) return { items: [], nextCursor: undefined };

  const bound = await new ExpertiseModel(db, scope.userId, scope.workspaceId).listDomainsForAgent(
    agentId,
  );
  const boundDomainIds = bound.map((b) => b.domain.id);
  const reviewedSet = new Set<string>();
  if (boundDomainIds.length > 0) {
    const reviewedRows = await db
      .select({ topicId: expertiseRuns.subjectId })
      .from(expertiseRuns)
      .where(
        and(
          inArray(expertiseRuns.domainId, boundDomainIds),
          eq(expertiseRuns.subjectType, 'topic'),
          inArray(
            expertiseRuns.subjectId,
            page.map((row) => row.topicId),
          ),
        ),
      )
      .groupBy(expertiseRuns.subjectId)
      .having(sql`count(distinct ${expertiseRuns.domainId}) >= ${boundDomainIds.length}`);
    for (const row of reviewedRows) reviewedSet.add(row.topicId);
  }

  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      lastActivityAt: row.lastActivityAt,
      messageCount: row.messageCount,
      reviewed: reviewedSet.has(row.topicId),
      title: row.title,
      topicId: row.topicId,
    })),
    nextCursor:
      hasMore && last
        ? { lastActivityAt: last.lastActivityAt.toISOString(), topicId: last.topicId }
        : undefined,
  };
};

/**
 * Resolves a bounded historical warm-up selection (explicit topic IDs or the most recent N),
 * validated against this agent's candidate topics and ordered chronologically so practice
 * runs replay oldest-to-newest along the growth curve.
 */
export const resolveHistoricalTopicSelection = async (
  db: LobeChatDatabase,
  scope: HistoricalTopicScope,
  agentId: string,
  options: HistoricalTopicSelectionOptions,
): Promise<{ lastActivityAt: Date | null; topicId: string }[]> => {
  const candidates = historicalTopicCandidates(db, scope, agentId);
  const scopeWhere = messageScopeWhere(scope);
  const lastActivity = max(messages.createdAt);

  if (options.topicIds) {
    const uniqueIds = [...new Set(options.topicIds)].slice(0, MAX_HISTORICAL_TOPIC_SELECTION);
    if (uniqueIds.length === 0) return [];

    return db
      .select({
        lastActivityAt: lastActivity,
        topicId: sql<string>`${messages.topicId}`,
      })
      .from(messages)
      .innerJoin(candidates, eq(candidates.topicId, messages.topicId))
      .where(
        and(
          scopeWhere,
          notTrashed(messages.isDeleted),
          notShareVisitorMessage(),
          inArray(messages.topicId, uniqueIds),
        ),
      )
      .groupBy(messages.topicId)
      .orderBy(asc(lastActivity), asc(messages.topicId));
  }

  if (options.limit && options.limit > 0) {
    const capped = Math.min(Math.floor(options.limit), MAX_HISTORICAL_TOPIC_SELECTION);
    const newest = await db
      .select({
        lastActivityAt: lastActivity,
        topicId: sql<string>`${messages.topicId}`,
      })
      .from(messages)
      .innerJoin(candidates, eq(candidates.topicId, messages.topicId))
      .where(and(scopeWhere, notTrashed(messages.isDeleted), notShareVisitorMessage()))
      .groupBy(messages.topicId)
      .orderBy(desc(lastActivity), desc(messages.topicId))
      .limit(capped);

    return newest.reverse();
  }

  return [];
};
