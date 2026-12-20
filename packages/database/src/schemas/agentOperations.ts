import { verifyRunStatuses } from '@lobechat/const/verify';
import type {
  AgentOperationCompletionReason,
  AgentOperationStatus,
  VerifyCheckItem,
} from '@lobechat/types';
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { amountNumeric, timestamps, timestamptz } from './_helpers';
import { agents } from './agent';
import { chatGroups } from './chatGroup';
import { tasks } from './task';
import { threads, topics } from './topic';
import { workspaces } from './workspace';

export interface AgentOperationInterruption {
  canResume: boolean;
  interruptedAt: string;
  reason: string;
}

export interface AgentOperationError {
  [key: string]: unknown;
  message?: string;
  stack?: string;
  type?: string;
}

export interface AgentOperationAppContext {
  defaultTaskAssigneeAgentId?: string;
  documentId?: string | null;
  /** The agent a builder run edits (scope `agent_builder`); the run itself is owned by the builder. */
  editingAgentId?: string;
  /** The group a Group Agent Builder run edits; recovered by intervention continuations. */
  editingGroupId?: string;
  groupId?: string | null;
  scope?: string | null;
  sessionId?: string;
  sourceMessageId?: string;
}

export const agentOperations = pgTable(
  'agent_operations',
  {
    // ---- Identity (operationId is supplied by the agent runtime) ----
    id: text('id').primaryKey().notNull(),

    /**
     * Preserved across user deletion — operations are valuable historical/audit data,
     * so this column is intentionally not a foreign key.
     */
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),

    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    topicId: text('topic_id').references(() => topics.id, { onDelete: 'set null' }),
    threadId: text('thread_id').references(() => threads.id, { onDelete: 'set null' }),
    taskId: text('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    chatGroupId: text('chat_group_id').references(() => chatGroups.id, { onDelete: 'set null' }),

    /** Self-reference for sub-agent operations spawned via callAgent. */
    parentOperationId: text('parent_operation_id'),

    /**
     * A source was permanently removed and its FK was cleared by ON DELETE SET NULL.
     * Unbound legacy operations and operations whose source is in the recycle bin
     * keep this null. Only the database trigger sets this marker.
     */
    sourceDeletedAt: timestamptz('source_deleted_at'),

    // ---- Lifecycle ----
    status: text('status').$type<AgentOperationStatus>().notNull(),
    completionReason: text('completion_reason').$type<AgentOperationCompletionReason>(),

    // ---- Verify (delivery checker) — DEPRECATED, moved to verify_runs ----
    // The plan snapshot + rollup status now live on `verify_runs` (the session
    // entity), which links back here via `verify_runs.operation_id`. These columns
    // are retained only to avoid an ALTER on this analytics table; they are no
    // longer read or written by the verify pipeline and are dropped in a later
    // cleanup migration.
    // Denormalized rollup of the verify (delivery checker) state. Shares the
    // single `verifyRunStatuses` set from `@lobechat/const/verify` so it can't drift
    // from `verify_runs.status`.
    /** @deprecated read from verify_runs.status */
    verifyStatus: text('verify_status', { enum: verifyRunStatuses }),
    /** @deprecated read from verify_runs.plan */
    verifyPlan: jsonb('verify_plan').$type<VerifyCheckItem[]>(),
    /** @deprecated read from verify_runs.plan_confirmed_at */
    verifyPlanConfirmedAt: timestamptz('verify_plan_confirmed_at'),

    startedAt: timestamptz('started_at'),
    completedAt: timestamptz('completed_at'),

    // ---- Execution summary ----
    stepCount: integer('step_count'),
    maxSteps: integer('max_steps'),
    forceFinish: boolean('force_finish'),
    interruption: jsonb('interruption').$type<AgentOperationInterruption>(),
    error: jsonb('error').$type<AgentOperationError>(),

    // ---- Cost & token aggregates (denormalized for analytics) ----
    // Kept nullable: NULL means "not measured yet" so orphaned/in-flight rows
    // don't pollute SUM/AVG aggregates as if they were $0 / 0-token operations.
    totalCost: amountNumeric('total_cost'),
    currency: text('currency').default('USD').notNull(),

    totalInputTokens: bigint('total_input_tokens', { mode: 'number' }),
    totalOutputTokens: bigint('total_output_tokens', { mode: 'number' }),
    totalTokens: bigint('total_tokens', { mode: 'number' }),

    llmCalls: integer('llm_calls'),
    toolCalls: integer('tool_calls'),
    humanInterventions: integer('human_interventions'),

    processingTimeMs: integer('processing_time_ms'),
    humanWaitingTimeMs: integer('human_waiting_time_ms'),

    /** Full Cost.byModel / byTool breakdown for slice-and-dice queries. */
    cost: jsonb('cost').$type<Record<string, unknown>>(),
    /** Full Usage breakdown (per-tool calls, errors, time). */
    usage: jsonb('usage').$type<Record<string, unknown>>(),
    costLimit: jsonb('cost_limit').$type<Record<string, unknown>>(),

    // ---- Runtime config snapshot ----
    model: text('model'),
    provider: text('provider'),
    modelRuntimeConfig: jsonb('model_runtime_config'),
    /** What initiated this operation (chat / signal / cron / bot / eval ...). */
    trigger: text('trigger'),

    /**
     * Extra appContext fields not extracted as columns
     * (sessionId, documentId, groupId, scope, sourceMessageId, ...).
     */
    appContext: jsonb('app_context').$type<AgentOperationAppContext>(),

    // ---- Trace storage ----
    /** S3 object key for the full ExecutionSnapshot JSON. */
    traceS3Key: text('trace_s3_key'),

    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),

    ...timestamps,
  },
  (t) => [
    index('agent_operations_user_id_idx').on(t.userId),
    index('agent_operations_workspace_id_idx').on(t.workspaceId),
    index('agent_operations_agent_id_idx').on(t.agentId),
    index('agent_operations_topic_id_idx').on(t.topicId),
    index('agent_operations_thread_id_idx').on(t.threadId),
    index('agent_operations_task_id_idx').on(t.taskId),
    index('agent_operations_chat_group_id_idx').on(t.chatGroupId),
    index('agent_operations_parent_operation_id_idx').on(t.parentOperationId),
    index('agent_operations_status_idx').on(t.status),
    /**
     * Live-run scans of `StaleOperationReaper`. Keyed on `created_at` rather
     * than `updated_at` on purpose: every write bumps `updated_at`, so an
     * index on it would cost the table its HOT updates.
     */
    index('agent_operations_running_created_at_idx')
      .on(t.createdAt)
      .where(sql`${t.status} = 'running'`),
    /**
     * Parked-run scans of `ParkedInterventionExpiry`, keyed on `created_at`
     * for the same HOT-update reason. Without it every sweep reads each
     * `waiting_for_human` row through `agent_operations_status_idx`.
     */
    index('agent_operations_waiting_for_human_created_at_idx')
      .on(t.createdAt)
      .where(sql`${t.status} = 'waiting_for_human'`),
    index('agent_operations_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('agent_operations_workspace_id_created_at_idx').on(t.workspaceId, t.createdAt),
    index('agent_operations_metadata_idx').using('gin', t.metadata),
  ],
);

export type NewAgentOperation = typeof agentOperations.$inferInsert;
export type AgentOperationItem = typeof agentOperations.$inferSelect;
