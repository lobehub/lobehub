import { createHash } from 'node:crypto';

import { type DescMessage, fromBinary, type MessageShape, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { type AgentTurnHead, RequestTrigger } from '@lobechat/types';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { InspectResponse } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { ConflictDetailSchema } from '@/server/modules/AgentLoop/proto/loop_pb';

import { childLinkSchema } from './childTypes';
import type { HistoryRef } from './historySnapshot';

// Timing is shared by the durable queue deadline and the transfer lease.
export const queueTimeoutMs = 120_000;

// The full head is private to execution Redis. operationLink projects the
// bounded set of identity, timing and business fields used after retirement.
export const stateSchema = z.object({
  acceptedSeq: z.number().int().positive().default(1),
  // Only APIs with an explicit cap have counters. Scope is this operation,
  // independent of argument rewrites, route changes and worker ownership.
  toolCallCounts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  // Consecutive todo calls at the end of the most recently registered batch.
  todoCallStreak: z.number().int().nonnegative().optional(),
  // The list itself lives only in the accepted receipt.
  todoReceiptKey: z.string().length(36).optional(),
  assistantMessageId: z.string(),
  attemptId: z.string().optional(),
  // The mutable dispatch cursor lives only in execution Redis.
  attemptCursor: z
    .object({
      count: z.number().int().positive(),
      iterationNo: z.number().int().positive(),
      attemptNo: z.number().int().positive(),
    })
    .optional(),
  // Set by the host at admission. Nested calls keep the initiating agent's
  // budget even when their model, tools and thread belong to another agent.
  billingAgentId: z.string().min(1).optional(),
  branchId: z.string().optional(),
  causeId: z.string().optional(),
  sourceDigest: z.string().length(64).optional(),
  child: childLinkSchema.optional(),
  claimId: z.string().optional(),
  claimedAtMs: z.number().int().positive().optional(),
  channelDeviceDigest: z.string().length(64).optional(),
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
      nativeSessionId: z
        .string()
        .regex(/^[-.\w]{1,128}$/)
        .optional(),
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
  activeAssistantId: z.string().optional(),
  completedIteration: z.number().int().nonnegative().optional(),
  // The step whose history was last compacted. It is not compacted again, so
  // a failed summary or a takeover never repeats one.
  compactedIteration: z.number().int().positive().optional(),
  placeholderIteration: z.number().int().positive().optional(),
  lastHeartbeatMs: z.number().optional(),
  originalMessageId: z.string().optional(),
  waitingStatus: z
    .enum(['waiting_for_human', 'waiting_for_client', 'waiting_for_async_tool'])
    .optional(),
  traceRef: z.string().optional(),
  historyCount: z.number().optional(),
  historyRev: z.number().int().positive().default(1),
  inputDigest: z.string().optional(),
  modelDeployment: z.string().optional(),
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
  summaryJson: z.string().optional(),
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
  /** Whether the topic was locked before the operation. Unset when the caller
   * manages the order itself. */
  branchLocked?: boolean;
  /** The history snapshot the plan read in this transaction refers to. */
  history?: HistoryRef;
  runtime?: InspectResponse;
  headVersion?: bigint;
  deployment?: LoopDeployment;
  db: LobeChatDatabase;
  row: AgentTurnHead;
  state: LoopState;
};
export const neverStarted = ({ runtime, state }: LockedTurn) =>
  !runtime?.found && !state.epoch && state.phase === 'queued';
// The host ended these turns itself: no worker took them, or it rejects them. It
// never confirms a Commit, so nothing may wait for that confirmation.
export const closedByHost = (state: LoopState) =>
  state.phase === 'committed' &&
  (!state.epoch || !!state.accessRevoked || state.commitId === 'execution-missing');
export type Scope = { userId: string; workspaceId?: string | null };
// The operation survives the execution namespace. It never owns the
// command stream, mutable lease, pending work, plan or tool receipts.
export function operationLink(s: LoopState) {
  const {
    agentShare,
    assistantMessageId,
    billingAgentId,
    branchId,
    child,
    channelDeviceDigest,
    commandDigest,
    causeId,
    sourceDigest,
    deploymentId,
    epoch,
    trigger,
    historyRev,
    generation,
    claimedAtMs,
    workerStartedAtMs,
    originActionId,
    commitDigest,
    commitId,
    sealedSeq,
    finishReason,
    tracePolicy,
    traceRef,
    webhookWake,
    gatewayRouteVersion,
    agentSignals,
    hasHooks,
    tailMessageId,
    accessRevoked,
    waitDurationMs,
  } = s;
  return {
    agentShare,
    assistantMessageId,
    billingAgentId,
    branchId,
    child,
    channelDeviceDigest,
    commandDigest,
    causeId,
    sourceDigest,
    deploymentId,
    epoch: epoch || undefined,
    trigger,
    historyRev,
    generation,
    claimedAtMs,
    workerStartedAtMs,
    originActionId,
    commitDigest,
    commitId,
    sealedSeq,
    finishReason,
    tracePolicy,
    traceRef,
    webhookWake,
    gatewayRouteVersion,
    agentSignals,
    hasHooks,
    tailMessageId,
    accessRevoked,
    waitDurationMs,
    externalType: s.external?.agentType,
  };
}

export function loopState(
  row: Pick<AgentTurnHead, 'metadata'> & Partial<Pick<AgentTurnHead, 'status'>>,
  deploymentId: string,
) {
  const link = row.metadata?.loop;
  if (!link || typeof link !== 'object') return;
  const phase =
    'commitId' in link ||
    (row.status &&
      ![
        'running',
        'waiting_for_human',
        'waiting_for_client',
        'waiting_for_async_tool',
        'idle',
      ].includes(row.status))
      ? 'committed'
      : row.status?.startsWith('waiting_for_')
        ? 'parked'
        : 'epoch' in link && link.epoch
          ? 'claimed'
          : 'queued';
  const result = stateSchema.safeParse({ ...link, phase, pending: phase !== 'committed' });
  if (result.success && result.data.deploymentId === deploymentId) return result.data;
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
  _purpose: 'effect' | 'sync' | 'interrupt' = 'effect',
) {
  if (
    !epoch ||
    epoch !== BigInt(state.epoch) ||
    !['claimed', 'dispatched'].includes(state.phase) ||
    !state.leaseUntilMs ||
    state.leaseUntilMs <= Date.now()
  )
    fenced();
}

export function assertRevision(state: LoopState, historyRev: bigint, seq: bigint) {
  if (historyRev !== BigInt(state.historyRev)) conflict(state, 'HISTORY_CHANGED');
  if (seq !== BigInt(state.acceptedSeq)) conflict(state, 'INBOX_AHEAD');
}

/** Nothing stored can restart this turn, so its admission has to be closed. */
export class UnrecoverableLaunchError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'UnrecoverableLaunchError';
  }
}
