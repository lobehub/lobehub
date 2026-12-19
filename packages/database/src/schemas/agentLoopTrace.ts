import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { createdAt, timestamps, timestamptz } from './_helpers';
import { agentOperations } from './agentOperations';

/**
 * One private archive per operation. The scheduler never reads these tables.
 * The operation owns the tenant and conversation, and remains the ACL source.
 */
export const agentLoopTraceArchives = pgTable(
  'agent_loop_trace_archives',
  {
    operationId: text('operation_id')
      .primaryKey()
      .references(() => agentOperations.id, { onDelete: 'cascade' }),
    deploymentId: text('deployment_id').notNull(),
    epoch: integer('epoch').notNull(),
    receivedSeq: integer('received_seq').notNull().default(0),
    coveredSeq: integer('covered_seq').notNull().default(0),
    expectedSeq: integer('expected_seq'),
    revision: integer('revision').notNull().default(0),
    state: text('state').notNull(),
    cause: text('cause'),
    missingReason: text('missing_reason'),
    exportKey: text('export_key'),
    retryAt: timestamptz('retry_at'),
    expiresAt: timestamptz('expires_at').notNull(),
    ...timestamps,
  },
  (t) => [
    index('agent_loop_trace_archives_expiry_idx').on(t.expiresAt),
    index('agent_loop_trace_archives_updated_idx').on(t.deploymentId, t.updatedAt, t.operationId),
    index('agent_loop_trace_archives_retry_idx').on(t.deploymentId, t.retryAt),
  ],
);

/** One small index entry per logical step. A batch shares one immutable object. */
export const agentLoopTraceSteps = pgTable(
  'agent_loop_trace_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    operationId: text('operation_id')
      .notNull()
      .references(() => agentLoopTraceArchives.operationId, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    epoch: integer('epoch').notNull(),
    runNo: integer('run_no').notNull(),
    stepType: text('step_type').notNull(),
    attemptId: text('attempt_id'),
    actionId: text('action_id'),
    digest: text('digest').notNull(),
    objectKey: text('object_key').notNull(),
    objectOffset: integer('object_offset').notNull(),
    /** References to the step's frozen context pool. No expanded request body. */
    poolIndex: jsonb('pool_index').$type<Record<string, unknown>>(),
    sizeBytes: integer('size_bytes').notNull(),
    startedAt: timestamptz('started_at').notNull(),
    completedAt: timestamptz('completed_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agent_loop_trace_steps_op_seq_idx').on(t.operationId, t.seq)],
);

/** A version pins the contiguous range that was published at a point in time. */
export const agentLoopTraceVersions = pgTable(
  'agent_loop_trace_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    operationId: text('operation_id')
      .notNull()
      .references(() => agentLoopTraceArchives.operationId, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    coveredSeq: integer('covered_seq').notNull(),
    state: text('state').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agent_loop_trace_versions_op_rev_idx').on(t.operationId, t.revision)],
);
