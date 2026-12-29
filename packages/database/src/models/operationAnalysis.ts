import type {
  OperationAnalysisReview,
  OperationAnalysisReviewSource,
  OperationClassificationResult,
  OperationFeedback,
} from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { operationAnalyses, type OperationAnalysisItem } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

/** The operation an analysis belongs to, with the scope copied onto the row. */
export interface OperationAnalysisTarget {
  agentId?: string | null;
  /** Root operation of the turn. */
  operationId: string;
  topicId?: string | null;
}

export interface SaveOperationFeedbackParams extends OperationAnalysisTarget {
  feedback: OperationFeedback;
}

export interface SaveOperationClassificationParams extends OperationAnalysisTarget {
  result: OperationClassificationResult;
}

/** One message of the turn a user message responds to, nearest first. */
export interface JudgedTurnMessage {
  content: string | null;
  /** The message itself carries an error (provider failure on an assistant row). */
  hasError: boolean;
  id: string;
  /** `metadata.operationId`: the operation that produced the message, when stamped. */
  operationId: string | null;
  /** The tool call behind a tool row failed (plugin error or `toolResultSuccess: false`). */
  pluginFailed: boolean;
  role: string;
}

/** Messages walked back from one user message before the walk gives up. */
export const MAX_JUDGED_TURN_MESSAGES = 60;

export interface SetOperationAnalysisReviewParams {
  operationId: string;
  /** `null` removes this source's review. */
  review: OperationAnalysisReview | null;
  source: OperationAnalysisReviewSource;
}

/**
 * Per-operation analyses owned by one user, scoped to a workspace when given.
 *
 * Classification and feedback are written by different steps at different times, so each save
 * upserts only its own columns and keeps the other half of the row intact.
 */
export class OperationAnalysisModel {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /**
   * Records how the user received the turn. A later judgement of the same operation (the user
   * edited and resent their message) replaces the earlier one.
   */
  saveFeedback = async ({ feedback, ...target }: SaveOperationFeedbackParams) => {
    return this.upsert(target, {
      confidence: feedback.confidence,
      evidence: feedback.evidence,
      fault: feedback.fault,
      feedbackVersion: feedback.feedbackVersion,
      labels: { feedback: feedback.labels },
      reason: feedback.reason,
      result: feedback.result,
      targetMessageId: feedback.targetMessageId,
      triggerMessageId: feedback.triggerMessageId,
    });
  };

  /** Records what the turn was about. A new taxonomy version replaces the earlier values. */
  saveClassification = async ({ result, ...target }: SaveOperationClassificationParams) => {
    return this.upsert(target, {
      category: result.category,
      intent: result.intent ?? null,
      labels: { classification: result.labels ?? {} },
      // Feedback has no metadata of its own yet, so classification provenance owns the column.
      metadata: result.metadata ?? null,
      model: result.model,
      provider: result.provider,
      secondaryCategory: result.secondaryCategory ?? null,
      taxonomyVersion: result.taxonomyVersion,
    });
  };

  findByOperationId = async (operationId: string): Promise<OperationAnalysisItem | undefined> => {
    const [row] = await this.db
      .select()
      .from(operationAnalyses)
      .where(and(eq(operationAnalyses.operationId, operationId), this.ownership()))
      .limit(1);

    return row;
  };

  /**
   * The previous turn a user message responds to: the messages on its parent chain back to (not
   * including) the previous user message, nearest first, each followed by the tool results
   * persisted as its children (a batch's tools sit beside the chain, not on it). Empty when the message is not
   * visible in this scope or has no parent. Depth-capped so a malformed parent chain cannot recurse forever.
   */
  readJudgedTurn = async (userMessageId: string): Promise<JudgedTurnMessage[]> => {
    // Same scope as `buildWorkspaceWhere` for messages: in a team workspace every member's rows
    // are visible (`user_id` is only the creator), so a reply another member's run produced in a
    // shared topic is still the turn being judged. Personal mode stays owner-only.
    const visible = (alias: 'm' | 'u') => {
      const scope = this.workspaceId
        ? sql`${sql.raw(alias)}.workspace_id = ${this.workspaceId}`
        : sql`${sql.raw(alias)}.user_id = ${this.userId} AND ${sql.raw(alias)}.workspace_id IS NULL`;
      return sql`${scope} AND ${sql.raw(alias)}.is_deleted IS NOT TRUE`;
    };

    const result = await this.db.execute(sql`
      WITH RECURSIVE turn (id, parent_id, role, depth) AS (
        SELECT m.id, m.parent_id, m.role, 1
        FROM messages m
        WHERE m.id = (
          SELECT u.parent_id FROM messages u
          WHERE u.id = ${userMessageId} AND ${visible('u')}
        )
          AND ${visible('m')}
          AND m.role <> 'user'
        UNION ALL
        SELECT m.id, m.parent_id, m.role, turn.depth + 1
        FROM messages m
        JOIN turn ON m.id = turn.parent_id
        WHERE turn.depth < ${MAX_JUDGED_TURN_MESSAGES}
          AND ${visible('m')}
          AND m.role <> 'user'
      )
      ,
      -- The runtime anchors a batch's tool results AND the continuation assistant on the calling
      -- assistant, so tool rows hang beside the spine, not on it. Pull them in after their caller.
      -- Rows already on the spine (older chains anchored on a tool row) are not repeated.
      members (id, depth, sub) AS (
        SELECT turn.id, turn.depth, 0 FROM turn
        UNION ALL
        SELECT m.id, turn.depth, 1
        FROM turn
        JOIN messages m ON m.parent_id = turn.id
        WHERE m.role = 'tool'
          AND ${visible('m')}
          AND m.id NOT IN (SELECT id FROM turn)
      )
      SELECT
        m.id,
        m.role,
        m.content,
        (m.error IS NOT NULL) AS has_error,
        m.metadata ->> 'operationId' AS operation_id,
        (
          (m.metadata ->> 'toolResultSuccess') = 'false'
          OR EXISTS (
            SELECT 1 FROM message_plugins p WHERE p.id = m.id AND p.error IS NOT NULL
          )
        ) AS plugin_failed
      FROM members
      JOIN messages m ON m.id = members.id
      ORDER BY members.depth ASC, members.sub ASC, m.id ASC
    `);

    const rows = (
      Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
    ) as {
      content: string | null;
      has_error: boolean;
      id: string;
      operation_id: string | null;
      plugin_failed: boolean;
      role: string;
    }[];

    return rows.map((row) => ({
      content: row.content,
      hasError: Boolean(row.has_error),
      id: row.id,
      operationId: row.operation_id,
      pluginFailed: Boolean(row.plugin_failed),
      role: row.role,
    }));
  };

  /**
   * Writes or clears one source's calibration check. Reviews survive re-analysis, since each one
   * carries the values it judged. Leaves `updatedAt` alone: a review is not a re-analysis.
   */
  static setReview = async (
    db: LobeChatDatabase,
    { operationId, review, source }: SetOperationAnalysisReviewParams,
  ): Promise<OperationAnalysisItem | null> => {
    const next = review
      ? sql`coalesce(${operationAnalyses.review}, '{}'::jsonb) || jsonb_build_object(${source}::text, ${JSON.stringify(review)}::jsonb)`
      : sql`nullif(${operationAnalyses.review} - ${source}::text, '{}'::jsonb)`;

    const [row] = await db
      .update(operationAnalyses)
      .set({ review: next, updatedAt: sql`${operationAnalyses.updatedAt}` })
      .where(eq(operationAnalyses.operationId, operationId))
      .returning();

    return row ?? null;
  };

  /**
   * Workspace rows belong to the workspace (any member's write lands on the same operation's row,
   * e.g. feedback from one member on a run another member's turn classified); personal rows to
   * their owner.
   */
  private ownership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, operationAnalyses);

  private upsert = async (
    { agentId, operationId, topicId }: OperationAnalysisTarget,
    values: Partial<typeof operationAnalyses.$inferInsert>,
  ) => {
    const scope = {
      ...(agentId !== undefined && { agentId }),
      ...(topicId !== undefined && { topicId }),
    };

    const [row] = await this.db
      .insert(operationAnalyses)
      .values({
        ...scope,
        ...values,
        operationId,
        userId: this.userId,
        workspaceId: this.workspaceId ?? null,
      })
      .onConflictDoUpdate({
        // `review` is left out on purpose; only `setReview` writes it.
        set: {
          ...scope,
          ...values,
          // Both writers share the column: replace this writer's key, keep the other one.
          labels: sql`coalesce(${operationAnalyses.labels}, '{}'::jsonb) || coalesce(excluded.labels, '{}'::jsonb)`,
          updatedAt: new Date(),
        },
        // Never touch another owner's row, whatever operation id the caller passed.
        setWhere: this.ownership(),
        target: operationAnalyses.operationId,
      })
      .returning();

    return row;
  };
}
