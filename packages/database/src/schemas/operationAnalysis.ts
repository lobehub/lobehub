import type {
  OperationAnalysisLabels,
  OperationAnalysisReviews,
  OperationFeedbackEvidence,
  OperationFeedbackFault,
  OperationFeedbackResult,
} from '@lobechat/types';
import { sql } from 'drizzle-orm';
import { index, jsonb, pgTable, real, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { timestamps } from './_helpers';
import { agents } from './agent';
import { agentOperations } from './agentOperations';
import { topics } from './topic';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * One analysis per root agent operation (one turn), filled by two independent writers:
 *
 * - classification, when the operation settles (category / intent, same vocabulary as
 *   `topic_analyses`);
 * - feedback, when the user's next message arrives (satisfaction with this turn, plus whether the
 *   turn hit a platform failure).
 *
 * Each writer upserts only its own columns, so either may land first. A new taxonomy or prompt
 * version overwrites the row; `review` keeps a snapshot of what it judged for comparison.
 */
export const operationAnalyses = pgTable(
  'operation_analyses',
  {
    // Only read in bulk for review and reporting, never linked, so no id prefix.
    id: uuid('id').defaultRandom().primaryKey().notNull(),

    operationId: text('operation_id')
      .references(() => agentOperations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: text('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    // Copied from the operation so nightly review reads by agent / topic without a join.
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    topicId: text('topic_id').references(() => topics.id, { onDelete: 'set null' }),

    // ---- Classification (written when the operation settles) ----
    taxonomyVersion: text('taxonomy_version'),
    category: text('category'),
    secondaryCategory: text('secondary_category'),
    intent: text('intent'),
    /** Model and provider that classified the operation. */
    model: text('model'),
    provider: text('provider'),

    // ---- Feedback (written when the user's next message arrives) ----
    feedbackVersion: text('feedback_version'),
    /** The assistant message that was judged. */
    targetMessageId: text('target_message_id'),
    /** The user message whose arrival triggered the judgement. */
    triggerMessageId: text('trigger_message_id'),
    /** Follows from `labels.feedback` since `v3`; earlier versions asked the model for it. */
    result: text('result').$type<OperationFeedbackResult>(),
    confidence: real('confidence'),
    reason: text('reason'),
    evidence: jsonb('evidence').$type<OperationFeedbackEvidence[]>(),
    /** Platform failure in the judged turn, decided from recorded errors. NULL = none. */
    fault: text('fault').$type<OperationFeedbackFault>(),

    /**
     * Every finer dimension of either writer, `{ classification?, feedback? }`. Add a dimension
     * here, not as a column. Each writer replaces only its own key.
     */
    labels: jsonb('labels').$type<OperationAnalysisLabels>(),

    /** How each part was produced (prompt versions, inputs), kept apart from what it concluded. */
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),

    /**
     * Calibration checks, at most one per source (human, judge). Written only through
     * `OperationAnalysisModel.setReview`; re-analysis keeps it. NULL = not reviewed.
     */
    review: jsonb('review').$type<OperationAnalysisReviews>(),

    ...timestamps,
  },
  (t) => [
    uniqueIndex('operation_analyses_operation_id_unique').on(t.operationId),
    index('operation_analyses_agent_id_created_at_idx').on(t.agentId, t.createdAt),
    index('operation_analyses_topic_id_idx').on(t.topicId),
    index('operation_analyses_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('operation_analyses_workspace_id_created_at_idx')
      .on(t.workspaceId, t.createdAt)
      .where(sql`${t.workspaceId} IS NOT NULL`),
  ],
);

export type OperationAnalysisItem = typeof operationAnalyses.$inferSelect;
export type NewOperationAnalysis = typeof operationAnalyses.$inferInsert;
