import type {
  AgentSenderMetadata,
  LoopAttemptTiming,
  LoopCleanupKind,
  LoopExternalUsage,
  LoopViewSnapshot,
  ModelUsage,
} from '@lobechat/types';
import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { createdAt, timestamps, timestamptz } from './_helpers';
import { agents } from './agent';
import { agentOperations } from './agentOperations';
import { messages } from './message';
import { topics } from './topic';

const turnReference = (name = 'turn_id') =>
  text(name)
    .notNull()
    .references(() => agentOperations.id, { onDelete: 'cascade' });

/** The default for future topics does not change this agent's active grants.
 * Only the exact agent row produced by that narrow write may reuse its old
 * revision. Any other write automatically supersedes this mapping. */
export const agentLoopAgentRevisions = pgTable('agent_loop_agent_revisions', {
  agentId: text('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  writtenRow: text('written_row').notNull(),
  grantRow: text('grant_row').notNull(),
});

/** A device may claim a delegated run once. Stream cursors and event identities
 * stay outside the operation row, including when trace recording is disabled. */
export const agentLoopExternalSessions = pgTable(
  'agent_loop_external_sessions',
  {
    turnId: turnReference().primaryKey(),
    sessionId: uuid('session_id').notNull(),
    deviceId: text('device_id').notNull(),
    dispatchId: text('dispatch_id'),
    producerId: uuid('producer_id'),
    committedSeq: integer('committed_seq').notNull().default(0),
    lastStepIndex: integer('last_step_index').notNull().default(0),
    assistantId: text('assistant_id').notNull(),
    tailId: text('tail_id').notNull(),
    finishReason: text('finish_reason').$type<'stop' | 'error' | 'interrupted'>(),
    ...timestamps,
  },
  (t) => [uniqueIndex('agent_loop_external_session').on(t.sessionId)],
);

/** ACK is committed atomically with the normal message/tool projections.
 * The journal stores identities and digests, never a copy of the transcript. */
export const agentLoopExternalEvents = pgTable(
  'agent_loop_external_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    sourceSeq: integer('source_seq').notNull(),
    eventKey: text('event_key').notNull(),
    digest: text('digest').notNull(),
    eventType: text('event_type').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_external_seq').on(t.turnId, t.sourceSeq),
    uniqueIndex('agent_loop_external_event').on(t.turnId, t.eventKey),
  ],
);

/** A topic's selected spine. Operation ownership and accepted sequence stay on agent_operations. */
export const agentLoopBranches = pgTable(
  'agent_loop_branches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    topicId: text('topic_id')
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    /** The authenticated personal or workspace principal, never a client-provided scope. */
    scopeKey: text('scope_key').notNull(),
    branch: text('branch').notNull(),
    activeTurnId: text('active_turn_id'),
    /** Recompute excerpts from authorized messages through this ID. Never cache message text here. */
    manualCompactThrough: text('manual_compact_through'),
    generation: integer('generation').notNull().default(0),
    historyRev: integer('history_rev').notNull().default(0),
    ...timestamps,
  },
  (t) => [uniqueIndex('agent_loop_branch_key').on(t.topicId, t.scopeKey, t.branch)],
);

/** A frozen, credential-free Plan protobuf. Ordinary model attempts do not rewrite it. */
export const agentLoopPlans = pgTable(
  'agent_loop_plans',
  {
    turnId: turnReference().primaryKey(),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => agentLoopBranches.id, { onDelete: 'cascade' }),
    /** The event that opened this run (a send, decision, result or queued follow-up). */
    causeId: text('cause_id').notNull(),
    plan: text('plan').notNull(),
    /** Authenticated encryption under the host vault key. Never sent to workers. */
    hostContext: text('host_context'),
    /** Revision fences and scoped discovery options. This is never sent to a worker. */
    hostSources: jsonb('host_sources').$type<Record<string, unknown>>(),
    digest: text('digest').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('agent_loop_plan_cause').on(t.branchId, t.causeId)],
);

/** Only changed identities and hashes are logged. Plan bodies stay in the
 * current row so a revoked skill, credential or document is never replayed. */
export const agentLoopPlanChanges = pgTable(
  'agent_loop_plan_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    revision: text('revision').notNull(),
    previousRevision: text('previous_revision'),
    anchor: integer('anchor').notNull(),
    policyVersion: text('policy_version').notNull(),
    changes: jsonb('changes')
      .$type<
        Array<{
          source: 'tool' | 'material';
          op: 'add' | 'remove' | 'replace';
          key: string;
          version: string;
        }>
      >()
      .notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agent_loop_plan_change_revision').on(t.turnId, t.revision)],
);

/** Durable commands. Sequence and idempotency key have independent uniqueness constraints. */
export const agentLoopInbox = pgTable(
  'agent_loop_inbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    scopeKey: text('scope_key').notNull(),
    commandId: text('command_id').notNull(),
    seq: integer('seq').notNull(),
    kind: text('kind').notNull(),
    digest: text('digest').notNull(),
    /** Encoded Command, omitting the original prompt already present in messages. */
    command: text('command').notNull(),
    /** A server-authorized relay display snapshot. Never forwarded in the worker command. */
    agentSender: jsonb('agent_sender').$type<AgentSenderMetadata>(),
    successorTurnId: text('successor_turn_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_inbox_command').on(t.scopeKey, t.commandId),
    uniqueIndex('agent_loop_inbox_seq').on(t.turnId, t.seq),
  ],
);

/** Park decisions survive retry and process loss, even after a later command has resumed the turn. */
export const agentLoopWaits = pgTable(
  'agent_loop_waits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    parkId: text('park_id').notNull(),
    deploymentId: text('deployment_id').notNull(),
    digest: text('digest').notNull(),
    epoch: integer('epoch').notNull(),
    seenSeq: integer('seen_seq').notNull(),
    /** Snapshot plus ordered changes encoded as Recovery. No live execution credentials. */
    recovery: text('recovery').notNull(),
    /** Only the last visible output and cursor. An observer never reads the recovery journal. */
    parkedView: jsonb('parked_view').$type<
      Pick<LoopViewSnapshot, 'attemptId' | 'context' | 'text' | 'viewSeq'> & { publicSeq: number }
    >(),
    waitFor: jsonb('wait_for').$type<string[]>().notNull(),
    deadline: timestamptz('deadline').notNull(),
    active: boolean('active').notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_loop_wait_decision').on(t.turnId, t.parkId),
    uniqueIndex('agent_loop_wait_active')
      .on(t.turnId)
      .where(sql`${t.active}`),
    index('agent_loop_wait_due')
      .on(t.deploymentId, t.deadline)
      .where(sql`${t.active}`),
  ],
);

export type LoopActionStatus =
  | 'pending'
  | 'approved'
  | 'limited'
  | 'rejected'
  | 'claimed'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'failed'
  | 'unknown';

/** Tool identity outlives the proposing operation. Only a verified claim activates a dispatch. */
export const agentLoopActions = pgTable(
  'agent_loop_actions',
  {
    id: text('id').primaryKey(),
    originTurn: turnReference('origin_turn'),
    ownerTurn: turnReference('owner_turn'),
    registrationId: text('registration_id').notNull(),
    registrationDigest: text('registration_digest').notNull(),
    /** Encoded Proposal, fixed before first exposure to an executor. */
    proposal: text('proposal').notNull(),
    /** Device-observed version before first approval. Never refreshed after registration. */
    resourceVersion: text('resource_version'),
    dispatchId: text('dispatch_id').notNull(),
    executor: text('executor').notNull(),
    waitInTurn: boolean('wait_in_turn').notNull(),
    status: text('status').$type<LoopActionStatus>().notNull(),
    version: integer('version').notNull(),
    deadline: timestamptz('deadline').notNull(),
    claimId: text('claim_id'),
    claimDigest: text('claim_digest'),
    claimedEpoch: integer('claimed_epoch'),
    expiresAt: timestamptz('expires_at'),
    /** Set atomically before the first possibly irreversible external call. */
    dispatchedAt: timestamptz('dispatched_at'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_loop_action_dispatch').on(t.dispatchId),
    index('agent_loop_action_origin').on(t.originTurn, t.registrationId),
    index('agent_loop_action_owner').on(t.ownerTurn, t.status),
    index('agent_loop_action_expiry')
      .on(t.deadline)
      .where(sql`${t.status} in ('pending','approved','claimed')`),
  ],
);

/** An append-only terminal result. The dispatch and the provider's receipt ID are independent fences. */
export const agentLoopReceipts = pgTable(
  'agent_loop_receipts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actionId: text('action_id')
      .notNull()
      .references(() => agentLoopActions.id, { onDelete: 'cascade' }),
    dispatchId: text('dispatch_id').notNull(),
    receiptId: text('receipt_id').notNull(),
    digest: text('digest').notNull(),
    /** A Receipt protobuf, including the scoped result and evidence reference. */
    receipt: text('receipt').notNull(),
    acceptedSeq: integer('accepted_seq').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_receipt_dispatch').on(t.dispatchId),
    uniqueIndex('agent_loop_receipt_action_key').on(t.actionId, t.receiptId),
  ],
);

/** Optional cold copies of sealed tool results. The FK outlives a deletion as
 * a null tombstone so an unbound PUT is always discoverable and collectable.
 * No user-controlled object keys or URLs are stored. */
export const agentLoopResultObjects = pgTable(
  'agent_loop_result_objects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    receiptId: uuid('receipt_id').references(() => agentLoopReceipts.id, { onDelete: 'set null' }),
    deploymentId: text('deployment_id').notNull(),
    scope: text('scope').notNull(),
    digest: text('digest').notNull(),
    size: integer('size').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamptz('next_at').notNull().defaultNow(),
    readyAt: timestamptz('ready_at'),
    retireAt: timestamptz('retire_at'),
  },
  (t) => [
    uniqueIndex('agent_loop_result_receipt').on(t.receiptId),
    index('agent_loop_result_due')
      .on(t.deploymentId, t.nextAt, t.id)
      .where(sql`${t.readyAt} is null OR ${t.receiptId} is null`),
  ],
);

/** Strict accounting mode. A compact attempt fence is durable before the provider is contacted. */
export const agentLoopAttempts = pgTable(
  'agent_loop_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    attemptId: text('attempt_id').notNull(),
    requestKey: text('request_key').notNull(),
    epoch: integer('epoch').notNull(),
    runNo: integer('run_no').notNull(),
    model: text('model').notNull(),
    provider: text('provider').notNull(),
    /** Digest of the model input, never a request with authorization headers. */
    digest: text('digest').notNull(),
    status: text('status').$type<'dispatched' | 'completed' | 'failed' | 'unknown'>().notNull(),
    /** Adapter evidence differs from reservation and settlement status. */
    disposition: text('disposition').$type<'not_sent' | 'rejected' | 'sent' | 'unknown'>(),
    evidenceVersion: integer('evidence_version').notNull().default(1),
    timing: jsonb('timing').$type<LoopAttemptTiming>(),
    usage: jsonb('usage').$type<ModelUsage>(),
    upstreamId: text('upstream_id'),
    completedAt: timestamptz('completed_at'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_loop_attempt_key').on(t.turnId, t.attemptId),
    uniqueIndex('agent_loop_attempt_request').on(t.turnId, t.requestKey),
    index('agent_loop_attempt_pending')
      .on(t.status, t.createdAt)
      .where(sql`${t.status} in ('dispatched','unknown')`),
  ],
);

/** Maps logical worker message IDs onto the existing message and message_plugins graph. */
export const agentLoopHistory = pgTable(
  'agent_loop_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    logicalId: text('logical_id').notNull(),
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    runNo: integer('run_no').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_history_logical').on(t.turnId, t.logicalId),
    index('agent_loop_history_message').on(t.messageId),
  ],
);

/** Scheduled effects are admitted with their source change, then delivered at least once. */
export const agentLoopOutbox = pgTable(
  'agent_loop_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: turnReference(),
    deploymentId: text('deployment_id').notNull(),
    eventId: text('event_id').notNull(),
    kind: text('kind')
      .$type<
        | 'start'
        | 'stop'
        | 'command'
        | 'receipt'
        | 'resume'
        | 'final'
        | 'expire'
        | 'child-start'
        | 'child-complete'
        | 'child-cancel'
        | 'cancel-children'
        | 'legacy-queue'
        | 'external-usage'
        | 'settle'
        | 'hook'
        | 'followUp'
        | 'watch'
      >()
      .notNull(),
    generation: integer('generation').notNull(),
    acceptedSeq: integer('accepted_seq').notNull(),
    externalUsage: jsonb('external_usage').$type<LoopExternalUsage>(),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamptz('next_at').notNull().defaultNow(),
    ackAt: timestamptz('ack_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('agent_loop_outbox_event').on(t.deploymentId, t.eventId),
    index('agent_loop_outbox_turn').on(t.turnId),
    index('agent_loop_outbox_due')
      .on(t.deploymentId, t.nextAt)
      .where(sql`${t.ackAt} is null`),
  ],
);

/** Minimal work that must survive the deletion of its originating operation.
 * No FK to the retired workspace, account or operation. Trace jobs have only
 * a hashed storage prefix. Billing identities live only until acknowledgement. */
export const agentLoopCleanup = pgTable(
  'agent_loop_cleanup',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deploymentId: text('deployment_id').notNull(),
    kind: text('kind').$type<LoopCleanupKind>().notNull(),
    tracePrefix: text('trace_prefix'),
    recheckAt: timestamptz('recheck_at'),
    turnId: text('turn_id'),
    userId: text('user_id'),
    workspaceId: text('workspace_id'),
    releaseSlot: boolean('release_slot'),
    reason: text('reason'),
    durationMs: integer('duration_ms'),
    externalUsage: jsonb('external_usage').$type<LoopExternalUsage>(),
    sourceSeq: integer('source_seq'),
    occurredAt: timestamptz('occurred_at'),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamptz('next_at').notNull().defaultNow(),
  },
  (t) => [index('agent_loop_cleanup_due').on(t.deploymentId, t.kind, t.nextAt, t.id)],
);

/**
 * A preparatory row exists before the operation, so it cannot reference
 * agent_operations. A crashed admission leaves a discoverable provisional
 * holder. No pricing, credentials or payment details belong in this table.
 */
export const agentLoopAdmissions = pgTable(
  'agent_loop_admissions',
  {
    turnId: text('turn_id').primaryKey(),
    deploymentId: text('deployment_id').notNull(),
    userId: text('user_id').notNull(),
    digest: text('digest').notNull(),
    holderId: text('holder_id').notNull(),
    policyVersion: integer('policy_version').notNull().default(1),
    slotMode: text('slot_mode').$type<'counted' | 'enforced' | 'exempt'>().notNull(),
    holdRequested: boolean('hold_requested').notNull(),
    phase: text('phase')
      .$type<'preparing' | 'bound' | 'settled' | 'released' | 'needs_review'>()
      .notNull(),
    retryAt: timestamptz('retry_at').notNull(),
    retries: integer('retries').notNull().default(0),
    lastError: text('last_error'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('agent_loop_admission_holder').on(t.holderId),
    index('agent_loop_admission_cleanup')
      .on(t.deploymentId, t.retryAt)
      .where(sql`${t.phase} in ('preparing','needs_review')`),
  ],
);
