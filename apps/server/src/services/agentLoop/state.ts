import { createHash } from 'node:crypto';

import { type DescMessage, fromBinary, type MessageShape, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { type AgentTurnHead, RequestTrigger } from '@lobechat/types';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ConflictDetailSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { childLinkSchema } from './childTypes';
import { historyOmissionsSchema } from './historyOmissions';

// Timing is shared by the durable queue deadline and the transfer lease.
export const queueTimeoutMs = 120_000;

/** The head holds only ownership, revision counters and identifiers. Large
 * plans, checkpoints, commands and diagnostics are stored independently. */
export const controlHeadSchema = z.object({
  acceptedSeq: z.number().int().positive(),
  epoch: z.number().int().nonnegative(),
  generation: z.number().int().positive(),
  ref: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
});
const stateSchema = z.object({
  control: controlHeadSchema.optional(),
  acceptedSeq: z.number().int().positive().default(1),
  // Only APIs with an explicit cap have counters. Scope is this operation,
  // independent of argument rewrites, route changes and worker ownership.
  toolCallCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  // Consecutive todo calls at the end of the most recently registered batch.
  todoCallStreak: z.number().int().nonnegative().optional(),
  // Existing async_tasks primary key. The list itself lives only in the receipt.
  todoReceiptKey: z.string().length(36).optional(),
  assistantMessageId: z.string(),
  attemptId: z.string().optional(),
  // Set by the host at admission. Nested calls keep the initiating agent's
  // budget even when their model, tools and thread belong to another agent.
  billingAgentId: z.string().min(1).optional(),
  branchId: z.string().optional(),
  causeId: z.string().optional(),
  child: childLinkSchema.optional(),
  claimId: z.string().optional(),
  claimedAtMs: z.number().int().positive().optional(),
  commandDigest: z.string(),
  commitDigest: z.string().optional(),
  commitId: z.string().optional(),
  contextJson: z.string().optional(),
  deploymentId: z.string(),
  gatewayRouteVersion: z.number().int().positive().optional(),
  epoch: z.number().int().nonnegative().default(0),
  external: z
    .object({
      binding: z.string(),
      deviceId: z.string(),
      agentType: z.string(),
      assistantId: z.string(),
      tailId: z.string(),
      sessionId: z.string().uuid(),
      committedSeq: z.number().int().nonnegative(),
      lastStepIndex: z.number().int().nonnegative(),
      dispatchId: z.string().max(512).optional(),
      producerId: z.string().uuid().optional(),
      finishReason: z.enum(['stop', 'error', 'interrupted']).optional(),
    })
    .optional(),
  finishReason: z.string().optional(),
  generation: z.number().int().positive().default(1),
  hasHooks: z.boolean().optional(),
  webhookWake: z
    .object({
      id: z.string().min(1),
      revision: z.string().length(64),
      channel: z.boolean(),
      termination: z.boolean(),
    })
    .optional(),
  startPending: z.boolean().optional(),
  legacyQueue: z.string().length(64).optional(),
  historyCount: z.number().optional(),
  historyOmissions: historyOmissionsSchema.optional(),
  historyRev: z.number().int().positive().default(1),
  inputDigest: z.string().optional(),
  modelDeployment: z.string().optional(),
  checkpointStoreId: z.string().min(1).max(80).optional(),
  leaseTransfers: z.number().int().nonnegative().optional(),
  leaseTransfer: z
    .object({
      priorClaimId: z.string().min(1).max(256),
      priorEpoch: z.number().int().positive(),
      priorGeneration: z.number().int().positive(),
      lastAttemptId: z.string().optional(),
      acknowledged: z.enum(['ready', 'missing']).optional(),
      coveredTrace: z.number().int().nonnegative().optional(),
    })
    .optional(),
  leaseUntilMs: z.number().optional(),
  needsReconciliation: z.boolean().optional(),
  originActionId: z.string().min(1).max(512).optional(),
  pending: z.boolean(),
  pendingCount: z.number().nonnegative().default(0),
  phase: z.enum(['queued', 'claimed', 'dispatched', 'parked', 'committed']),
  agentShare: z
    .object({
      agentId: z.string().min(1),
      shareId: z.string().min(1),
      visitorUserId: z.string().min(1),
    })
    .optional(),
  trigger: z.enum(RequestTrigger).optional(),
  sealedSeq: z.number().optional(),
  accessRevoked: z.boolean().optional(),
  stopRequested: z.boolean().optional(),
  tailMessageId: z.string().optional(),
  systemRole: z.string().optional(),
  agentSignals: z.literal(true).optional(),
  tracePolicy: z.enum(['full', 'off']).default('off'),
  traceSealStatus: z.enum(['done', 'interrupted', 'error']).optional(),
  traceSeq: z.number().nonnegative().default(0),
  workerId: z.string().optional(),
  workerStartedAtMs: z.number().int().positive().optional(),
  slotMode: z.enum(['enforced', 'counted', 'exempt']).optional(),
  slotRenewedAtMs: z.number().optional(),
  parkId: z.string().max(512).optional(),
  parkDeadlineMs: z.number().int().positive().optional(),
  waitStartedAtMs: z.number().optional(),
  waitDurationMs: z.number().nonnegative().optional(),
  billingReason: z.string().optional(),
});

export type LoopState = z.infer<typeof stateSchema>;
export type LockedTurn = {
  controlChanged?: boolean;
  deployment?: LoopDeployment;
  db: LobeChatDatabase;
  row: AgentTurnHead;
  state: LoopState;
};
export type Scope = { userId: string; workspaceId?: string | null };
export function loopState(row: Pick<AgentTurnHead, 'metadata'>, deploymentId: string) {
  const state = stateSchema.safeParse(row.metadata?.loop);
  if (!state.success || state.data.deploymentId !== deploymentId) return;
  // A single-model owner always acquired epoch 1. Its earlier journal
  // omitted counters that were constants on that protocol.
  const data = state.data;
  if (!data.branchId && data.claimId && data.epoch === 0) {
    data.epoch = 1;
    if (data.phase === 'committed') {
      data.sealedSeq = 1;
      data.historyRev = 2;
    }
  }
  return data;
}

export const sha256 = (value: string | Uint8Array) =>
  createHash('sha256').update(value).digest('hex');
export const attemptIdFor = (claimId: string) => 'attempt-' + claimId;
export const finalEventId = (turnId: string) => turnId + ':final';
export const scopeKey = (scope: Scope) =>
  scope.workspaceId ? 'workspace:' + scope.workspaceId : 'user:' + scope.userId;
export const encode = <T extends DescMessage>(schema: T, value: MessageShape<T>) =>
  Buffer.from(toBinary(schema, value)).toString('base64');
export const decode = <T extends DescMessage>(schema: T, value: string) =>
  fromBinary(schema, Buffer.from(value, 'base64'));

export function invalid(): never {
  throw new ConnectError('Invalid turn request', Code.InvalidArgument);
}

export function fenced(): never {
  throw new ConnectError('STALE_EPOCH', Code.FailedPrecondition);
}

export function reused(): never {
  throw new ConnectError('KEY_REUSED', Code.AlreadyExists);
}

export function revoked(): never {
  throw new ConnectError('REVOKED', Code.PermissionDenied);
}

export function conflict(state: LoopState, reason: 'HISTORY_CHANGED' | 'INBOX_AHEAD'): never {
  throw new ConnectError(reason, Code.Aborted, undefined, [
    {
      desc: ConflictDetailSchema,
      value: {
        acceptedSeq: BigInt(state.acceptedSeq),
        historyRev: BigInt(state.historyRev),
        reason,
      },
    },
  ]);
}

export function assertEpoch(
  state: LoopState,
  epoch: bigint,
  purpose: 'effect' | 'sync' | 'interrupt' = 'effect',
) {
  if (
    (purpose === 'effect' && state.leaseTransfer && state.leaseTransfer.acknowledged !== 'ready') ||
    !epoch ||
    epoch !== BigInt(state.epoch) ||
    !['claimed', 'dispatched'].includes(state.phase) ||
    (state.leaseUntilMs && state.leaseUntilMs <= Date.now())
  )
    fenced();
}

export function assertRevision(state: LoopState, historyRev: bigint, seq: bigint) {
  if (historyRev !== BigInt(state.historyRev)) conflict(state, 'HISTORY_CHANGED');
  if (seq !== BigInt(state.acceptedSeq)) conflict(state, 'INBOX_AHEAD');
}
