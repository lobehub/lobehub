import {
  type CreateThreadParams,
  RequestTrigger,
  type ThreadMetadata,
  ThreadStatus,
} from '@lobechat/types';
import { and, desc, eq, exists, inArray, isNull, notExists, sql } from 'drizzle-orm';

import { agentOperations, messages, type ThreadItem, threads, topics } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { keepThreadBranch, withoutBranch } from '../utils/loopBranch';
import { deleteLoopSource } from '../utils/loopDeletion';
import { notShareVisitorTopic } from '../utils/shareVisitor';
import {
  hasLiveParentTopic,
  notChannelTopic,
  topicParentsVisibleTo,
} from '../utils/topicVisibility';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

/**
 * Per-thread subagent metrics, derived from the child messages at read time
 * (single source of truth = the messages, not a denormalized write). Mirrors
 * `aggregateSubagentMetrics` in the app: SUM of assistant `usage.totalTokens`
 * (prefer the promoted `usage` column, fall back to legacy `metadata.usage`),
 * COUNT of `role='tool'`, and a pinned model. Folded onto `metadata.*` so the
 * subagent inspector chip can read it without hydrating the child messages.
 */
const subagentMetricColumns = {
  _model: sql<
    string | null
  >`MAX(CASE WHEN ${messages.role} = 'assistant' THEN ${messages.model} END)`.as('_sa_model'),
  _totalToolCalls: sql<number>`COUNT(CASE WHEN ${messages.role} = 'tool' THEN 1 END)`.as(
    '_sa_tool_calls',
  ),
  _totalTokens:
    sql<number>`COALESCE(SUM(CASE WHEN ${messages.role} = 'assistant' THEN (COALESCE(${messages.usage}, ${messages.metadata} -> 'usage') ->> 'totalTokens')::numeric END), 0)`.as(
      '_sa_total_tokens',
    ),
};

type ThreadMetricRow = ThreadItem & {
  _model: string | null;
  _totalToolCalls: number | string;
  _totalTokens: number | string;
};

/** Fold the SQL-derived metric columns onto `metadata` and drop the temp keys. */
const foldSubagentMetrics = (rows: ThreadMetricRow[]): ThreadItem[] =>
  rows.map(({ _model, _totalToolCalls, _totalTokens, ...thread }) => {
    const totalToolCalls = Number(_totalToolCalls);
    const totalTokens = Number(_totalTokens);
    return {
      ...thread,
      metadata: {
        ...thread.metadata,
        ...(totalToolCalls > 0 && { totalToolCalls }),
        ...(totalTokens > 0 && { totalTokens }),
        ...(_model && { model: _model }),
      },
    };
  });

const queryColumns = {
  agentId: threads.agentId,
  createdAt: threads.createdAt,
  groupId: threads.groupId,
  id: threads.id,
  metadata: threads.metadata,
  parentThreadId: threads.parentThreadId,
  sourceMessageId: threads.sourceMessageId,
  status: threads.status,
  title: threads.title,
  topicId: threads.topicId,
  type: threads.type,
  updatedAt: threads.updatedAt,
};

export class ThreadModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
  }

  private ownership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, threads);

  /**
   * In workspace mode `ownership()` matches every member's threads, so a bulk
   * "clear all" would wipe teammates' rows. Destructive sweeps must
   * additionally pin `user_id` to the caller (personal mode is unchanged —
   * ownership already scopes to the user there).
   */
  private mine = () => and(this.ownership(), eq(threads.userId, this.userId));

  /** Trashing a topic intentionally leaves its threads intact for restore.
   * Public thread reads must respect the same scope as the parent listing. */
  private visibleToCaller = () => {
    const scope = { userId: this.userId, workspaceId: this.workspaceId };
    return and(
      this.ownership(),
      exists(
        this.db
          .select({ id: topics.id })
          .from(topics)
          .where(
            and(
              eq(topics.id, threads.topicId),
              buildWorkspaceWhere(scope, topics),
              topicParentsVisibleTo(scope),
              notChannelTopic(),
              notShareVisitorTopic(),
            ),
          ),
      ),
    );
  };

  create = async (params: CreateThreadParams) => {
    // @ts-ignore
    const [result] = await this.db
      .insert(threads)
      .values(
        buildWorkspacePayload(
          { userId: this.userId, workspaceId: this.workspaceId },
          {
            status: ThreadStatus.Active,
            ...params,
            ...('metadata' in params && { metadata: withoutBranch(params.metadata) }),
          },
        ),
      )
      .onConflictDoNothing()
      .returning();

    return result;
  };

  delete = async (id: string) => {
    return deleteLoopSource(
      this.db,
      threads,
      and(eq(threads.id, id), this.ownership()),
      (tx, filter) => tx.delete(threads).where(filter),
    );
  };

  deleteAll = async () => {
    return deleteLoopSource(this.db, threads, this.mine(), (tx, filter) =>
      tx.delete(threads).where(filter),
    );
  };

  query = async () => {
    const data = await this.db
      .select(queryColumns)
      .from(threads)
      .where(this.visibleToCaller())
      .orderBy(desc(threads.updatedAt));

    return data as ThreadItem[];
  };

  queryByTopicId = async (topicId: string) => {
    // LEFT JOIN + GROUP BY threads.id (PK ⇒ Postgres lets us select the plain
    // thread columns alongside the per-thread aggregates). `threadId` join
    // naturally scopes to in-thread rows, excluding the spawning parent.
    const data = await this.db
      .select({ ...queryColumns, ...subagentMetricColumns })
      .from(threads)
      .leftJoin(messages, eq(messages.threadId, threads.id))
      .where(
        and(
          eq(threads.topicId, topicId),
          this.visibleToCaller(),
          sql`COALESCE(${threads.metadata} ->> 'onboardingUnderstanding', '') = ''`,
          // NOTICE:
          // Internal Agent Signal and onboarding Understanding runs create
          // isolation threads that must stay out of the user-facing sub-agent
          // attachment list. Ordinary onboarding threads remain visible.
          // Sub-agents of a task-result wakeup inherit its `task_callback`
          // trigger: server-started follow-ups, kept out of the list the same way.
          notExists(
            this.db
              .select({ id: agentOperations.id })
              .from(agentOperations)
              .where(
                and(
                  eq(agentOperations.threadId, threads.id),
                  inArray(agentOperations.trigger, [
                    RequestTrigger.AgentSignal,
                    RequestTrigger.TaskCallback,
                  ]),
                ),
              ),
          ),
        ),
      )
      .groupBy(threads.id)
      .orderBy(desc(threads.updatedAt));

    return foldSubagentMetrics(data as ThreadMetricRow[]);
  };

  findVisibleById = async (id: string) => {
    const [row] = await this.db
      .select()
      .from(threads)
      .where(and(eq(threads.id, id), this.visibleToCaller()))
      .limit(1);
    return row;
  };

  /** The internal runtime may own a channel or visitor thread. */
  findById = async (id: string) => {
    return this.db.query.threads.findFirst({
      where: and(eq(threads.id, id), this.ownership(), hasLiveParentTopic(threads.topicId)),
    });
  };

  /**
   * Compare-and-set an existing thread into `processing` for a new run.
   *
   * Succeeds only while the row still carries the `status` and
   * `metadata.operationId` the caller validated, so two concurrent follow-ups
   * to the same sub-agent thread cannot both start a run on it.
   *
   * @returns whether this caller won the claim
   */
  claimForRun = async (
    id: string,
    expected: { operationId?: string | null; status?: ThreadItem['status'] },
    metadata: ThreadMetadata,
  ): Promise<boolean> => {
    const rows = await this.db
      .update(threads)
      .set({
        metadata: keepThreadBranch(metadata),
        status: ThreadStatus.Processing,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(threads.id, id),
          this.ownership(),
          expected.status ? eq(threads.status, expected.status) : isNull(threads.status),
          // COALESCE instead of `IS NULL` on the extracted path: a bare jsonb null
          // test breaks the planner once the table carries a pg_search index (see
          // `__tests__/jsonbNullTest.test.ts`).
          expected.operationId
            ? sql`${threads.metadata} ->> 'operationId' = ${expected.operationId}`
            : sql`COALESCE(${threads.metadata} ->> 'operationId', '') = ''`,
        ),
      )
      .returning({ id: threads.id });

    return rows.length > 0;
  };

  /**
   * Record the operation id of a run that just started. The run is scheduled
   * before its id is known here, so it may already have settled the thread;
   * that metadata holds its final usage and error and must not be replaced.
   * An external agent may also have bound its native session to the thread by
   * now (`heteroSessionId`, written at its stream start); that one is kept.
   */
  attachRunOperation = async (id: string, metadata: ThreadMetadata) => {
    return this.db
      .update(threads)
      .set({
        metadata: sql`${keepThreadBranch(metadata)} || jsonb_strip_nulls(jsonb_build_object('heteroSessionId', ${threads.metadata} -> 'heteroSessionId'))`,
        updatedAt: new Date(),
      })
      .where(
        and(eq(threads.id, id), this.ownership(), eq(threads.status, ThreadStatus.Processing)),
      );
  };

  /**
   * Compare-and-set a `processing` thread into the terminal status of its run.
   *
   * `value.metadata.startedAt` must be the value the caller read: every claim
   * rewrites it, so an earlier run cannot close a follow-up that claimed the
   * thread after that read. The operation id is written after the run starts,
   * so it may still be empty; the caller decides whether an empty id is its own.
   *
   * @returns whether this caller settled the thread
   */
  settleRun = async (
    id: string,
    operationId: string,
    value: { metadata: ThreadMetadata; status: ThreadStatus },
  ): Promise<boolean> => {
    const rows = await this.db
      .update(threads)
      .set({
        ...value,
        ...(value.metadata !== undefined && { metadata: keepThreadBranch(value.metadata) }),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(threads.id, id),
          this.ownership(),
          eq(threads.status, ThreadStatus.Processing),
          sql`COALESCE(${threads.metadata} ->> 'operationId', '') IN ('', ${operationId})`,
          sql`COALESCE(${threads.metadata} ->> 'startedAt', '') = ${value.metadata.startedAt ?? ''}`,
        ),
      )
      .returning({ id: threads.id });

    return rows.length > 0;
  };

  update = async (id: string, value: Partial<ThreadItem>) => {
    return this.db
      .update(threads)
      .set({
        ...value,
        ...(value.metadata !== undefined && { metadata: keepThreadBranch(value.metadata) }),
        updatedAt: new Date(),
      })
      .where(and(eq(threads.id, id), this.ownership()));
  };
}
